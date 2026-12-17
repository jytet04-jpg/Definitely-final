import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowLeft,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileAudio,
  FileText,
  Folder,
  History,
  Indent,
  Info,
  Link2,
  Lock,
  LockOpen,
  Outdent,
  Paintbrush,
  Palette,
  Paperclip,
  Pin,
  Plus,
  Redo2,
  Star,
  Tag as TagIcon,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { useNotes } from '../context/NotesContext';
import {
  ChecklistItem,
  CodeBlock,
  EditorMode,
  Note,
  NoteAttachment,
  NoteBlock,
  NoteType,
  PaperStyle,
  SmartCardMeta,
  TableData,
} from '../types/models';
import {
  getCssFontFamily,
  NOTE_COLORS_LIGHT,
  parseSketchList,
  resolveAccentForText,
  resolveNoteCardSurface,
  serializeSketchList,
} from '../constants/theme';
import { DrawingCanvas, DrawingCanvasHandle } from '../components/DrawingCanvas';
import {
  ActiveFormatsState,
  EMPTY_ACTIVE_FORMATS,
  RichFormatCommand,
  RichFormattingToolbar,
} from '../components/RichFormattingToolbar';
import {
  hasRichHtmlContent,
  joinRichHtml,
  plainTextToRichHtml,
  richHtmlToPlainText,
  sanitizeRichTextHtml,
} from '../utils/richText';
import { PrivateSafeAuthDialog } from '../components/PrivateSafeAuthDialog';
import {
  dataUrlToBytes,
  extractInkpadBlobId,
  loadAttachmentBytes,
  registerProtectedBlobProvider,
  saveAttachmentBlob,
} from '../services/attachmentStore';
import { deliverExportBlob } from '../services/exportService';
import { useResolvedAttachmentUrl } from '../utils/useResolvedAttachmentUrl';

function sanitizeExternalLinkUrl(rawUrl: string): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  if (/^(https?:|mailto:)/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (
        parsed.protocol === 'http:' ||
        parsed.protocol === 'https:' ||
        parsed.protocol === 'mailto:'
      ) {
        return parsed.toString();
      }
    } catch {
      return null;
    }
    return null;
  }
  if (/^[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z]{2,}([:/?#].*)?$/.test(trimmed)) {
    try {
      const parsed = new URL(`https://${trimmed}`);
      return parsed.toString();
    } catch {
      return null;
    }
  }
  return null;
}

interface NoteEditorScreenProps {
  noteId: number;
  initialType?: NoteType;
  initialNotebookId?: number | null;
  onBack: () => void;
  onOpenHistory: (savedNoteId: number) => void;
  onOpenInfo: (note: Note) => void;
  onExportNote: (note: Note) => void;
}

interface EditorSnapshot {
  title: string;
  notebookId: number | null;
  notebookName: string;
  tagsCsv: string;
  colorHex: string;
  isPinned: boolean;
  isFavorite: boolean;
  isPrivate: boolean;
  noteFont: string;
  noteFontSize: number;
  blocks: NoteBlock[];
}

const MAX_UNDO_HISTORY = 100;

function makeTextBlock(text = '', html?: string): NoteBlock {
  const cleanHtml =
    html !== undefined
      ? sanitizeRichTextHtml(html)
      : text
      ? plainTextToRichHtml(text)
      : '';
  return cleanHtml
    ? { id: crypto.randomUUID(), kind: 'TEXT', text, html: cleanHtml }
    : { id: crypto.randomUUID(), kind: 'TEXT', text };
}

function getBlockRichHtml(b: Extract<NoteBlock, { kind: 'TEXT' }>): string {
  return b.html !== undefined
    ? sanitizeRichTextHtml(b.html)
    : plainTextToRichHtml(b.text);
}

function isTextBlockEmpty(b: Extract<NoteBlock, { kind: 'TEXT' }>): boolean {
  return !b.text.trim() && !hasRichHtmlContent(b.html);
}

function normalizeBlocks(rawBlocks: NoteBlock[]): NoteBlock[] {
  const merged: NoteBlock[] = [];
  for (const b of rawBlocks) {
    const prev = merged[merged.length - 1];
    if (b.kind === 'TEXT' && prev && prev.kind === 'TEXT') {
      const prevEmpty = isTextBlockEmpty(prev);
      const nextEmpty = isTextBlockEmpty(b);
      if (prevEmpty && nextEmpty) {
        continue;
      }
      if (prevEmpty) {
        merged[merged.length - 1] = b;
        continue;
      }
      if (nextEmpty) {
        continue;
      }
      const joinedText = `${prev.text}\n${b.text}`;
      const joinedHtml = joinRichHtml(getBlockRichHtml(prev), getBlockRichHtml(b));
      merged[merged.length - 1] = {
        ...prev,
        text: joinedText,
        html: joinedHtml || undefined,
      };
    } else {
      merged.push(b);
    }
  }

  if (merged.length === 0 || merged[merged.length - 1].kind !== 'TEXT') {
    merged.push(makeTextBlock(''));
  }
  return merged;
}

function parseLinkList(rawJson?: string | null): SmartCardMeta[] {
  if (!rawJson || !rawJson.trim()) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((item): item is Partial<SmartCardMeta> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          url: String(item.url || ''),
          title: String(item.title || ''),
          description: String(item.description || ''),
          category: String(item.category || 'Bookmark'),
          iconUrl: item.iconUrl ?? null,
          coverImageUrl: item.coverImageUrl ?? null,
        }));
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Partial<SmartCardMeta>;
      if (obj.url || obj.title || obj.description) {
        return [
          {
            url: String(obj.url || ''),
            title: String(obj.title || ''),
            description: String(obj.description || ''),
            category: String(obj.category || 'Bookmark'),
            iconUrl: obj.iconUrl ?? null,
            coverImageUrl: obj.coverImageUrl ?? null,
          },
        ];
      }
    }
  } catch {
    // Ignore malformed JSON
  }
  return [];
}

function parseTableList(rawJson?: string | null): TableData[] {
  if (!rawJson || !rawJson.trim()) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (t): t is TableData =>
          Boolean(t && typeof t === 'object' && Array.isArray((t as TableData).cells))
      );
    }
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as TableData).cells)) {
      return [parsed as TableData];
    }
  } catch {
    // Ignore malformed JSON
  }
  return [];
}

function parseCodeBlockList(rawJson?: string | null): CodeBlock[] {
  if (!rawJson || !rawJson.trim()) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((item): item is Partial<CodeBlock> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          id: String(item.id || crypto.randomUUID()),
          language: String(item.language || 'text'),
          code: String(item.code || ''),
        }));
    }
  } catch {
    // Ignore malformed JSON
  }
  return [];
}

function hydrateBlocksFromNote(note: Note): NoteBlock[] {
  if (note.blocksJson && note.blocksJson.trim()) {
    try {
      const parsed = JSON.parse(note.blocksJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const valid = parsed.filter(
          (item): item is NoteBlock =>
            Boolean(item && typeof item === 'object' && typeof item.kind === 'string')
        );
        if (valid.length > 0) {
          return normalizeBlocks(valid);
        }
      }
    } catch {
      // Fallback to legacy fields
    }
  }

  const blocks: NoteBlock[] = [];
  if (note.content && note.content.trim().length > 0) {
    blocks.push(makeTextBlock(note.content));
  }

  try {
    const checklist = JSON.parse(note.checklistJson || '[]');
    if (Array.isArray(checklist) && checklist.length > 0) {
      blocks.push({ id: crypto.randomUUID(), kind: 'CHECKLIST', items: checklist });
    }
  } catch {
    // Ignore
  }

  for (const dataUrl of parseSketchList(note.sketchPath)) {
    blocks.push({ id: crypto.randomUUID(), kind: 'SKETCH', dataUrl });
  }

  try {
    const attachments = JSON.parse(note.attachmentsJson || '[]');
    if (Array.isArray(attachments)) {
      for (const att of attachments) {
        if (att && typeof att === 'object') {
          blocks.push({ id: crypto.randomUUID(), kind: 'ATTACHMENT', attachment: att });
        }
      }
    }
  } catch {
    // Ignore
  }

  for (const table of parseTableList(note.tableDataJson)) {
    blocks.push({ id: crypto.randomUUID(), kind: 'TABLE', table });
  }

  for (const cb of parseCodeBlockList(note.codeBlocksJson)) {
    blocks.push({
      id: cb.id || crypto.randomUUID(),
      kind: 'CODE',
      language: cb.language,
      code: cb.code,
    });
  }

  for (const link of parseLinkList(note.smartCardMetaJson)) {
    blocks.push({ id: crypto.randomUUID(), kind: 'LINK', link });
  }

  return normalizeBlocks(blocks);
}

function isPdfAttachment(att: NoteAttachment): boolean {
  return (
    att.mimeType === 'application/pdf' ||
    att.name.toLowerCase().endsWith('.pdf')
  );
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function cloneBlock(b: NoteBlock): NoteBlock {
  switch (b.kind) {
    case 'TEXT':
      return { ...b };
    case 'ATTACHMENT':
      return { ...b, attachment: { ...b.attachment } };
    case 'SKETCH':
      return { ...b };
    case 'TABLE':
      return {
        ...b,
        table: {
          rows: b.table.rows,
          cols: b.table.cols,
          cells: b.table.cells.map((row) => [...row]),
        },
      };
    case 'CHECKLIST':
      return { ...b, items: b.items.map((item) => ({ ...item })) };
    case 'CODE':
      return { ...b };
    case 'LINK':
      return { ...b, link: { ...b.link } };
  }
}

function areBlocksEqual(a: NoteBlock[], b: NoteBlock[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.id !== y.id || x.kind !== y.kind) return false;
    switch (x.kind) {
      case 'TEXT': {
        const yt = y as typeof x;
        if (x.text !== yt.text) return false;
        if ((x.html || '') !== (yt.html || '')) return false;
        break;
      }
      case 'ATTACHMENT':
        if (x.attachment.id !== (y as typeof x).attachment.id) return false;
        break;
      case 'SKETCH': {
        const ys = y as typeof x;
        if (
          x.dataUrl !== ys.dataUrl ||
          (x.paperStyle || 'BLANK') !== (ys.paperStyle || 'BLANK')
        ) {
          return false;
        }
        break;
      }
      case 'CODE': {
        const yc = y as typeof x;
        if (x.language !== yc.language || x.code !== yc.code) return false;
        break;
      }
      case 'LINK': {
        const yl = (y as typeof x).link;
        if (
          x.link.url !== yl.url ||
          x.link.title !== yl.title ||
          x.link.description !== yl.description ||
          x.link.category !== yl.category
        ) {
          return false;
        }
        break;
      }
      case 'CHECKLIST': {
        const yi = (y as typeof x).items;
        if (x.items.length !== yi.length) return false;
        for (let k = 0; k < x.items.length; k++) {
          if (
            x.items[k].id !== yi[k].id ||
            x.items[k].text !== yi[k].text ||
            x.items[k].isChecked !== yi[k].isChecked ||
            x.items[k].indentLevel !== yi[k].indentLevel
          ) {
            return false;
          }
        }
        break;
      }
      case 'TABLE': {
        const yt = (y as typeof x).table;
        if (
          x.table.rows !== yt.rows ||
          x.table.cols !== yt.cols ||
          x.table.cells.length !== yt.cells.length
        ) {
          return false;
        }
        for (let r = 0; r < x.table.cells.length; r++) {
          if (x.table.cells[r].length !== yt.cells[r].length) return false;
          for (let c = 0; c < x.table.cells[r].length; c++) {
            if (x.table.cells[r][c] !== yt.cells[r][c]) return false;
          }
        }
        break;
      }
    }
  }
  return true;
}

function createEmptySnapshot(
  defaultFont: string,
  defaultFontSize: number
): EditorSnapshot {
  return {
    title: '',
    notebookId: null,
    notebookName: 'Uncategorized',
    tagsCsv: '',
    colorHex: '#FFFFFF',
    isPinned: false,
    isFavorite: false,
    isPrivate: false,
    noteFont: defaultFont,
    noteFontSize: defaultFontSize,
    blocks: [makeTextBlock('')],
  };
}

function cloneSnapshot(s: EditorSnapshot): EditorSnapshot {
  return {
    ...s,
    blocks: s.blocks.map(cloneBlock),
  };
}

function areSnapshotsEqual(a: EditorSnapshot, b: EditorSnapshot): boolean {
  if (a === b) return true;
  if (
    a.title !== b.title ||
    a.notebookId !== b.notebookId ||
    a.notebookName !== b.notebookName ||
    a.tagsCsv !== b.tagsCsv ||
    a.colorHex !== b.colorHex ||
    a.isPinned !== b.isPinned ||
    a.isFavorite !== b.isFavorite ||
    a.isPrivate !== b.isPrivate ||
    a.noteFont !== b.noteFont ||
    a.noteFontSize !== b.noteFontSize
  ) {
    return false;
  }
  return areBlocksEqual(a.blocks, b.blocks);
}

interface RichTextEditorHandle {
  focus: (toEnd?: boolean) => void;
  execCommand: (command: RichFormatCommand) => void;
  splitAtCursor: () => {
    beforeText: string;
    beforeHtml: string;
    afterText: string;
    afterHtml: string;
  };
  getSelectedText: () => string;
  getActiveFormats: () => ActiveFormatsState;
  el: HTMLDivElement | null;
}

interface RichTextBlockEditorProps {
  text: string;
  html?: string;
  placeholder: string;
  fontFamily: string;
  fontSizePx: number;
  spellCheck: boolean;
  onChange: (nextText: string, nextHtml: string) => void;
  onFocusTrack: (formats: ActiveFormatsState) => void;
  onActiveFormatsChange: (formats: ActiveFormatsState) => void;
  registerHandle: (handle: RichTextEditorHandle | null) => void;
}

function RichTextBlockEditor({
  text,
  html,
  placeholder,
  fontFamily,
  fontSizePx,
  spellCheck,
  onChange,
  onFocusTrack,
  onActiveFormatsChange,
  registerHandle,
}: RichTextBlockEditorProps) {
  const localRef = useRef<HTMLDivElement | null>(null);
  const lastCommittedHtmlRef = useRef<string>('');
  const savedRangeRef = useRef<Range | null>(null);
  const isComposingRef = useRef<boolean>(false);

  const desiredHtml = useMemo(
    () =>
      sanitizeRichTextHtml(
        html !== undefined ? html : plainTextToRichHtml(text)
      ),
    [html, text]
  );

  useLayoutEffect(() => {
    const el = localRef.current;
    if (!el) return;
    if (desiredHtml !== lastCommittedHtmlRef.current) {
      el.innerHTML = desiredHtml;
      lastCommittedHtmlRef.current = desiredHtml;
      savedRangeRef.current = null;
    }
  }, [desiredHtml]);

  const saveSelection = useCallback((): Range | null => {
    const el = localRef.current;
    if (!el) return null;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return savedRangeRef.current;
    const range = sel.getRangeAt(0);
    if (el.contains(range.commonAncestorContainer)) {
      const cloned = range.cloneRange();
      savedRangeRef.current = cloned;
      return cloned;
    }
    return savedRangeRef.current;
  }, []);

  const restoreSelection = useCallback((toEndIfMissing = true) => {
    const el = localRef.current;
    if (!el) return;
    const sel = window.getSelection();
    if (!sel) return;

    if (sel.rangeCount > 0) {
      const curRange = sel.getRangeAt(0);
      if (el.contains(curRange.commonAncestorContainer)) {
        savedRangeRef.current = curRange.cloneRange();
        if (document.activeElement !== el) {
          el.focus({ preventScroll: true });
        }
        return;
      }
    }

    el.focus({ preventScroll: true });
    if (
      savedRangeRef.current &&
      el.contains(savedRangeRef.current.startContainer) &&
      el.contains(savedRangeRef.current.endContainer)
    ) {
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
      return;
    }

    if (toEndIfMissing) {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
      savedRangeRef.current = range.cloneRange();
    }
  }, []);

  const computeActiveFormats = useCallback((): ActiveFormatsState => {
    const el = localRef.current;
    if (!el) return EMPTY_ACTIVE_FORMATS;
    const sel = window.getSelection();
    const activeNode =
      sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)
        ? sel.anchorNode
        : savedRangeRef.current &&
          el.contains(savedRangeRef.current.startContainer)
        ? savedRangeRef.current.startContainer
        : null;

    if (!activeNode) return EMPTY_ACTIVE_FORMATS;

    const hasAncestorTag = (tagNames: string[]): boolean => {
      let cur: Node | null = activeNode;
      while (cur && cur !== el) {
        if (cur.nodeType === Node.ELEMENT_NODE) {
          const t = (cur as HTMLElement).tagName.toUpperCase();
          if (tagNames.includes(t)) return true;
        }
        cur = cur.parentNode;
      }
      return false;
    };

    let bold = false;
    let italic = false;
    let underline = false;
    let bulletList = false;
    let numberedList = false;

    try {
      if (document.activeElement === el || el.contains(document.activeElement)) {
        bold = document.queryCommandState('bold');
        italic = document.queryCommandState('italic');
        underline = document.queryCommandState('underline');
        bulletList = document.queryCommandState('insertUnorderedList');
        numberedList = document.queryCommandState('insertOrderedList');
      }
    } catch {
      // Ignore queryCommandState errors
    }

    return {
      bold: bold || hasAncestorTag(['B', 'STRONG']),
      italic: italic || hasAncestorTag(['I', 'EM']),
      underline: underline || hasAncestorTag(['U']),
      bulletList: bulletList || hasAncestorTag(['UL']),
      numberedList: numberedList || hasAncestorTag(['OL']),
      h1: hasAncestorTag(['H1']),
      h2: hasAncestorTag(['H2', 'H3']),
      quote: hasAncestorTag(['BLOCKQUOTE']),
    };
  }, []);

  const commitDomState = useCallback(() => {
    const el = localRef.current;
    if (!el) return;
    const cleanHtml = sanitizeRichTextHtml(el.innerHTML);
    const nextText = richHtmlToPlainText(cleanHtml);
    lastCommittedHtmlRef.current = cleanHtml;
    onChange(nextText, cleanHtml);
    onActiveFormatsChange(computeActiveFormats());
  }, [computeActiveFormats, onActiveFormatsChange, onChange]);

  const syncSelectionState = useCallback(() => {
    const el = localRef.current;
    if (!el) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
      saveSelection();
      onActiveFormatsChange(computeActiveFormats());
    }
  }, [computeActiveFormats, onActiveFormatsChange, saveSelection]);

  useEffect(() => {
    const onSelectionChange = () => {
      syncSelectionState();
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [syncSelectionState]);

  const handleRef = useMemo<RichTextEditorHandle>(
    () => ({
      get el() {
        return localRef.current;
      },
      focus: (toEnd = false) => {
        const el = localRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        if (toEnd) {
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          const sel = window.getSelection();
          if (sel) {
            sel.removeAllRanges();
            sel.addRange(range);
          }
          savedRangeRef.current = range.cloneRange();
        } else {
          restoreSelection(true);
        }
        onFocusTrack(computeActiveFormats());
      },
      getActiveFormats: () => computeActiveFormats(),
      getSelectedText: () => {
        const el = localRef.current;
        if (!el) return '';
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
          return sel.getRangeAt(0).toString();
        }
        if (
          savedRangeRef.current &&
          el.contains(savedRangeRef.current.startContainer) &&
          el.contains(savedRangeRef.current.endContainer)
        ) {
          return savedRangeRef.current.toString();
        }
        return '';
      },
      splitAtCursor: () => {
        const el = localRef.current;
        if (!el) {
          const rawHtml = lastCommittedHtmlRef.current;
          return {
            beforeText: richHtmlToPlainText(rawHtml),
            beforeHtml: rawHtml,
            afterText: '',
            afterHtml: '',
          };
        }
        restoreSelection(true);
        const sel = window.getSelection();
        const range =
          sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)
            ? sel.getRangeAt(0).cloneRange()
            : savedRangeRef.current &&
              el.contains(savedRangeRef.current.startContainer) &&
              el.contains(savedRangeRef.current.endContainer)
            ? savedRangeRef.current.cloneRange()
            : null;

        if (!range) {
          const rawHtml = sanitizeRichTextHtml(el.innerHTML);
          return {
            beforeText: richHtmlToPlainText(rawHtml),
            beforeHtml: rawHtml,
            afterText: '',
            afterHtml: '',
          };
        }

        const beforeRange = document.createRange();
        beforeRange.selectNodeContents(el);
        beforeRange.setEnd(range.startContainer, range.startOffset);

        const afterRange = document.createRange();
        afterRange.selectNodeContents(el);
        afterRange.setStart(range.endContainer, range.endOffset);

        const tmpBefore = document.createElement('div');
        tmpBefore.appendChild(beforeRange.cloneContents());
        const beforeHtml = sanitizeRichTextHtml(tmpBefore.innerHTML);
        const beforeText = richHtmlToPlainText(beforeHtml);

        const tmpAfter = document.createElement('div');
        tmpAfter.appendChild(afterRange.cloneContents());
        const afterHtml = sanitizeRichTextHtml(tmpAfter.innerHTML);
        const afterText = richHtmlToPlainText(afterHtml);

        return { beforeText, beforeHtml, afterText, afterHtml };
      },
      execCommand: (command: RichFormatCommand) => {
        const el = localRef.current;
        if (!el) return;
        restoreSelection(true);

        try {
          document.execCommand('defaultParagraphSeparator', false, 'div');
        } catch {
          // Ignore unsupported browser setting
        }

        const active = computeActiveFormats();

        switch (command) {
          case 'bold':
            document.execCommand('bold', false);
            break;
          case 'italic':
            document.execCommand('italic', false);
            break;
          case 'underline':
            document.execCommand('underline', false);
            break;
          case 'bulletList':
            document.execCommand('insertUnorderedList', false);
            break;
          case 'numberedList':
            document.execCommand('insertOrderedList', false);
            break;
          case 'h1':
            document.execCommand('formatBlock', false, active.h1 ? 'div' : 'H1');
            break;
          case 'h2':
            document.execCommand('formatBlock', false, active.h2 ? 'div' : 'H2');
            break;
          case 'quote':
            document.execCommand(
              'formatBlock',
              false,
              active.quote ? 'div' : 'BLOCKQUOTE'
            );
            break;
          case 'timestamp': {
            const stamp = new Date().toLocaleString([], {
              dateStyle: 'short',
              timeStyle: 'short',
            });
            const inserted = document.execCommand('insertText', false, stamp);
            if (!inserted) {
              const sel = window.getSelection();
              if (sel && sel.rangeCount > 0) {
                const r = sel.getRangeAt(0);
                r.deleteContents();
                const node = document.createTextNode(stamp);
                r.insertNode(node);
                r.setStartAfter(node);
                r.collapse(true);
                sel.removeAllRanges();
                sel.addRange(r);
              }
            }
            break;
          }
          case 'hr': {
            document.execCommand('insertHorizontalRule', false);
            const lastChild = el.lastElementChild;
            if (!lastChild || lastChild.tagName.toUpperCase() === 'HR') {
              const spacer = document.createElement('div');
              spacer.innerHTML = '<br>';
              el.appendChild(spacer);
              const r = document.createRange();
              r.setStart(spacer, 0);
              r.collapse(true);
              const sel = window.getSelection();
              if (sel) {
                sel.removeAllRanges();
                sel.addRange(r);
              }
            }
            break;
          }
        }

        saveSelection();
        commitDomState();
      },
    }),
    [
      commitDomState,
      computeActiveFormats,
      onFocusTrack,
      restoreSelection,
      saveSelection,
    ]
  );

  useEffect(() => {
    registerHandle(handleRef);
    return () => registerHandle(null);
  }, [handleRef, registerHandle]);

  const isEmpty = !text && !hasRichHtmlContent(html);

  return (
    <div className="relative">
      {isEmpty && (
        <div
          aria-hidden="true"
          style={{
            fontFamily,
            fontSize: `${fontSizePx}px`,
            lineHeight: 1.55,
          }}
          className="pointer-events-none absolute inset-x-0 top-0 py-0.5 text-[#4A4458]/40 dark:text-[#C8C0DD]/40 select-none"
        >
          {placeholder}
        </div>
      )}
      <div
        ref={localRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={placeholder}
        spellCheck={spellCheck}
        style={{
          fontFamily,
          fontSize: `${fontSizePx}px`,
          lineHeight: 1.55,
        }}
        onFocus={() => {
          saveSelection();
          onFocusTrack(computeActiveFormats());
        }}
        onMouseUp={() => syncSelectionState()}
        onTouchEnd={() => syncSelectionState()}
        onKeyUp={() => syncSelectionState()}
        onBlur={() => {
          saveSelection();
        }}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false;
          saveSelection();
          commitDomState();
        }}
        onInput={() => {
          if (isComposingRef.current) return;
          saveSelection();
          commitDomState();
        }}
        onPaste={(e) => {
          e.preventDefault();
          const htmlData = e.clipboardData.getData('text/html');
          const textData = e.clipboardData.getData('text/plain');
          if (htmlData) {
            const clean = sanitizeRichTextHtml(htmlData);
            if (clean) {
              document.execCommand('insertHTML', false, clean);
            } else if (textData) {
              document.execCommand('insertText', false, textData);
            }
          } else if (textData) {
            document.execCommand('insertText', false, textData);
          }
          saveSelection();
          commitDomState();
        }}
        className="inkpad-rich-editor min-h-[1.75em] w-full py-0.5 break-words focus:outline-none"
      />
    </div>
  );
}

async function downloadNoteAttachment(
  attachment: NoteAttachment,
  emitToast: (message: string) => void
): Promise<void> {
  try {
    let bytes: Uint8Array | null = null;
    let resolvedMime = attachment.mimeType || 'application/octet-stream';

    if (attachment.uriOrPath.startsWith('data:')) {
      const parsed = dataUrlToBytes(attachment.uriOrPath);
      if (parsed) {
        bytes = parsed.bytes;
        resolvedMime = parsed.mimeType || resolvedMime;
      }
    } else {
      const loaded = await loadAttachmentBytes(attachment.uriOrPath, resolvedMime, {
        skipMemoryCache: true,
      });
      if (loaded) {
        bytes = loaded.bytes;
        resolvedMime = loaded.mimeType || resolvedMime;
      }
    }

    if (!bytes) {
      emitToast('Could not read attachment data');
      return;
    }

    const buf = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    ) as ArrayBuffer;
    const blob = new Blob([buf], { type: resolvedMime });
    const res = await deliverExportBlob(
      blob,
      attachment.name || 'attachment',
      resolvedMime
    );
    emitToast(
      res.location ? `Saved to ${res.location}` : `Saved ${res.filename}`
    );
  } catch (err) {
    emitToast(
      err instanceof Error ? err.message : 'Failed to save attachment'
    );
  }
}

interface PdfAttachmentCardProps {
  attachment: NoteAttachment;
  onDownload: () => void;
  onRemove: () => void;
}

function PdfAttachmentCard({ attachment, onDownload, onRemove }: PdfAttachmentCardProps) {
  const [showPreview, setShowPreview] = useState(false);
  const effectiveHref = useResolvedAttachmentUrl(
    attachment.uriOrPath,
    'application/pdf',
    'application/pdf'
  );

  return (
    <div className="rounded-2xl border border-black/10 dark:border-white/15 bg-white/75 dark:bg-black/25 p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-500/12 text-red-600 dark:text-red-400">
            <FileText className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate">{attachment.name}</div>
            <div className="text-[11px] opacity-65 tabular-nums">
              PDF · {formatFileSize(attachment.sizeBytes)}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={!effectiveHref}
            onClick={() => setShowPreview((v) => !v)}
            className="flex items-center gap-1 rounded-lg border border-black/10 dark:border-white/15 px-2.5 py-1 text-xs font-semibold text-[#673AB7] dark:text-[#D1C4E9] hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50"
          >
            {showPreview ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            <span>{showPreview ? 'Hide' : 'Preview'}</span>
          </button>
          <button
            type="button"
            onClick={onDownload}
            className="flex items-center gap-1 rounded-lg border border-black/10 dark:border-white/15 px-2.5 py-1 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/10"
            title="Download PDF"
          >
            <Download className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onRemove}
            className="rounded-lg p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
            title="Remove PDF"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {showPreview && effectiveHref && (
        <iframe
          src={effectiveHref}
          title={attachment.name}
          referrerPolicy="no-referrer"
          className="w-full h-96 rounded-xl border border-black/10 dark:border-white/15 bg-white"
        />
      )}
    </div>
  );
}

function ResolvedMediaAttachmentCard({
  attachment,
  onDownload,
  onRemove,
}: {
  attachment: NoteAttachment;
  onDownload: () => void;
  onRemove: () => void;
}) {
  const isImage = attachment.mimeType.startsWith('image/');
  const isAudio = attachment.mimeType.startsWith('audio/');
  const allowedPrefix = isImage ? 'image/' : isAudio ? 'audio/' : undefined;
  const resolvedSrc = useResolvedAttachmentUrl(
    attachment.uriOrPath,
    attachment.mimeType || 'application/octet-stream',
    allowedPrefix
  );

  if (isImage) {
    return (
      <div className="rounded-2xl border border-black/10 dark:border-white/15 bg-white/75 dark:bg-black/25 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold truncate">{attachment.name}</span>
          <button
            type="button"
            onClick={onRemove}
            className="rounded p-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 shrink-0"
            title="Remove photo"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
        {resolvedSrc && (
          <img
            src={resolvedSrc}
            alt={attachment.name}
            className="max-h-72 w-full rounded-xl object-contain bg-black/5 dark:bg-black/30"
          />
        )}
      </div>
    );
  }

  if (isAudio) {
    return (
      <div className="rounded-2xl border border-black/10 dark:border-white/15 bg-white/75 dark:bg-black/25 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <FileAudio className="h-4 w-4 text-[#673AB7] dark:text-[#B388FF] shrink-0" />
            <span className="text-xs font-semibold truncate">{attachment.name}</span>
          </div>
          <button
            type="button"
            onClick={onRemove}
            className="rounded p-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 shrink-0"
            title="Remove audio"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
        {resolvedSrc && <audio controls src={resolvedSrc} className="w-full h-9" />}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-black/10 dark:border-white/15 bg-white/70 dark:bg-black/25 p-3 flex items-center justify-between gap-2">
      <button
        type="button"
        onClick={onDownload}
        className="flex items-center gap-2 min-w-0 text-xs font-semibold text-[#673AB7] dark:text-[#D1C4E9] hover:underline text-left"
        title="Download attachment"
      >
        <Paperclip className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{attachment.name}</span>
        <Download className="h-3.5 w-3.5 shrink-0 opacity-75" />
      </button>
      <button
        type="button"
        onClick={onRemove}
        className="rounded p-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
        title="Remove attachment"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function getPaperPreviewStyle(paperStyle?: PaperStyle): React.CSSProperties {
  if (paperStyle === 'RULED') {
    return {
      backgroundImage:
        'repeating-linear-gradient(to bottom, transparent 0px, transparent 27px, rgba(148,163,184,0.35) 28px)',
    };
  }
  if (paperStyle === 'GRID') {
    return {
      backgroundImage:
        'linear-gradient(to right, rgba(148,163,184,0.28) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.28) 1px, transparent 1px)',
      backgroundSize: '24px 24px',
    };
  }
  if (paperStyle === 'DOTTED') {
    return {
      backgroundImage:
        'radial-gradient(rgba(148,163,184,0.5) 1.25px, transparent 1.25px)',
      backgroundSize: '20px 20px',
    };
  }
  return {};
}

function SketchBlockCard({
  dataUrl,
  paperStyle,
  onEdit,
  onRemove,
}: {
  dataUrl: string;
  paperStyle?: PaperStyle;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const resolvedSrc = useResolvedAttachmentUrl(dataUrl, 'image/png', 'image/');

  return (
    <div className="rounded-2xl border border-black/10 dark:border-white/15 bg-white p-3">
      <div className="flex items-center justify-between mb-2 text-xs text-[#4A4458]">
        <span className="font-semibold">Sketch</span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onEdit}
            className="flex items-center gap-1 font-semibold text-[#673AB7] hover:underline"
          >
            <Paintbrush className="h-3.5 w-3.5" />
            <span>Edit</span>
          </button>
          <button
            type="button"
            onClick={onRemove}
            className="flex items-center gap-1 font-semibold text-red-600 hover:underline"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Remove</span>
          </button>
        </div>
      </div>
      <div
        style={getPaperPreviewStyle(paperStyle)}
        className="overflow-hidden rounded-xl bg-white"
      >
        {resolvedSrc && (
          <img
            src={resolvedSrc}
            alt="Sketch"
            className="max-h-72 w-full object-contain"
          />
        )}
      </div>
    </div>
  );
}

export function NoteEditorScreen({
  noteId,
  initialType = 'TEXT',
  initialNotebookId = null,
  onBack,
  onOpenHistory,
  onOpenInfo,
  onExportNote,
}: NoteEditorScreenProps) {
  const {
    settings,
    isDarkTheme,
    allNotebooks,
    isPrivateSafeUnlocked,
    isLanClient,
    getNoteById,
    saveNote,
    unlockPrivateSafeAndWait,
    setPrivateSafePasscode,
    registerBackHandler,
    registerPreFlushHandler,
    emitToast,
  } = useNotes();

  const existingNote = useMemo(
    () => (noteId > 0 ? getNoteById(noteId) : undefined),
    [noteId, getNoteById]
  );

  const [currentNoteId, setCurrentNoteId] = useState<number>(noteId);
  const currentNoteIdRef = useRef<number>(noteId);

  const effectiveNoteId = currentNoteId > 0 ? currentNoteId : noteId;
  const activeSavedNote = useMemo(
    () => (effectiveNoteId > 0 ? getNoteById(effectiveNoteId) : undefined),
    [effectiveNoteId, getNoteById]
  );
  const [draft, setDraft] = useState<EditorSnapshot>(() =>
    createEmptySnapshot(settings.editorFontFamily, settings.editorFontSizeSp)
  );
  const [editorMode, setEditorMode] = useState<EditorMode>(settings.defaultEditorMode);

  const [showSketchCanvas, setShowSketchCanvas] = useState(false);
  const [editingSketchBlockId, setEditingSketchBlockId] = useState<string | null>(null);
  const drawingCanvasRef = useRef<DrawingCanvasHandle | null>(null);
  const showSketchCanvasRef = useRef<boolean>(showSketchCanvas);
  showSketchCanvasRef.current = showSketchCanvas;
  const editingSketchBlockIdRef = useRef<string | null>(editingSketchBlockId);
  editingSketchBlockIdRef.current = editingSketchBlockId;
  const [showColorMenu, setShowColorMenu] = useState(false);
  const [showAuthGate, setShowAuthGate] = useState(false);
  const [showMovePrivateAuth, setShowMovePrivateAuth] = useState(false);
  const [remoteConflictNote, setRemoteConflictNote] = useState<Note | null>(null);
  const remoteConflictRef = useRef<Note | null>(null);
  remoteConflictRef.current = remoteConflictNote;
  const [historyCounts, setHistoryCounts] = useState({ past: 0, future: 0 });

  const photoInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);

  const richEditorRefs = useRef<Map<string, RichTextEditorHandle>>(new Map());
  const activeTextBlockIdRef = useRef<string | null>(null);
  const pendingFocusBlockIdRef = useRef<string | null>(null);
  const [activeFormats, setActiveFormats] = useState<ActiveFormatsState>(
    EMPTY_ACTIVE_FORMATS
  );

  const draftRef = useRef<EditorSnapshot>(draft);
  const lastSavedSnapshotRef = useRef<EditorSnapshot>(cloneSnapshot(draft));
  const autoSaveTimerRef = useRef<number | null>(null);
  const historyRef = useRef<{
    past: EditorSnapshot[];
    present: EditorSnapshot;
    future: EditorSnapshot[];
  }>({
    past: [],
    present: cloneSnapshot(draft),
    future: [],
  });
  const pendingBurstBaseRef = useRef<EditorSnapshot | null>(null);
  const textCommitTimerRef = useRef<number | null>(null);
  const hydratedKeyRef = useRef<string | null>(null);
  const lastKnownRemoteTsRef = useRef<number>(0);
  const pendingLocalSaveRef = useRef<boolean>(false);
  const prevUnlockedRef = useRef<boolean>(isPrivateSafeUnlocked);
  const isPrivateSafeUnlockedRef = useRef<boolean>(isPrivateSafeUnlocked);
  isPrivateSafeUnlockedRef.current = isPrivateSafeUnlocked;
  const activeSavedNoteRef = useRef<Note | undefined>(activeSavedNote);
  activeSavedNoteRef.current = activeSavedNote;
  const existingNoteRef = useRef<Note | undefined>(existingNote);
  existingNoteRef.current = existingNote;

  const syncHistoryCounts = useCallback(() => {
    setHistoryCounts({
      past:
        historyRef.current.past.length + (pendingBurstBaseRef.current ? 1 : 0),
      future: historyRef.current.future.length,
    });
  }, []);

  const flushPendingBurst = useCallback(() => {
    if (textCommitTimerRef.current !== null) {
      window.clearTimeout(textCommitTimerRef.current);
      textCommitTimerRef.current = null;
    }
    const base = pendingBurstBaseRef.current;
    if (base) {
      pendingBurstBaseRef.current = null;
      if (!areSnapshotsEqual(base, draftRef.current)) {
        historyRef.current.past.push(base);
        if (historyRef.current.past.length > MAX_UNDO_HISTORY) {
          historyRef.current.past.shift();
        }
        historyRef.current.present = cloneSnapshot(draftRef.current);
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      if (textCommitTimerRef.current !== null) {
        window.clearTimeout(textCommitTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    return registerProtectedBlobProvider(() => {
      const ids: string[] = [];
      const collect = (snap: EditorSnapshot | null | undefined) => {
        if (!snap) return;
        for (const b of snap.blocks) {
          if (b.kind === 'ATTACHMENT') {
            const id = extractInkpadBlobId(b.attachment?.uriOrPath);
            if (id) ids.push(id);
          } else if (b.kind === 'SKETCH') {
            const id = extractInkpadBlobId(b.dataUrl);
            if (id) ids.push(id);
          }
        }
      };
      collect(draftRef.current);
      collect(lastSavedSnapshotRef.current);
      collect(pendingBurstBaseRef.current);
      for (const s of historyRef.current.past) collect(s);
      collect(historyRef.current.present);
      for (const s of historyRef.current.future) collect(s);
      return ids;
    });
  }, []);

  const applyDraftChange = useCallback(
    (
      updater: (prev: EditorSnapshot) => EditorSnapshot,
      mode: 'immediate' | 'coalesce' = 'immediate'
    ) => {
      const current = draftRef.current;
      const next = updater(current);
      if (areSnapshotsEqual(current, next)) return;

      if (mode === 'immediate') {
        flushPendingBurst();
        historyRef.current.past.push(cloneSnapshot(current));
        if (historyRef.current.past.length > MAX_UNDO_HISTORY) {
          historyRef.current.past.shift();
        }
        historyRef.current.present = cloneSnapshot(next);
        historyRef.current.future = [];
        draftRef.current = next;
        setDraft(next);
        syncHistoryCounts();
        return;
      }

      if (!pendingBurstBaseRef.current) {
        pendingBurstBaseRef.current = cloneSnapshot(current);
      }
      historyRef.current.future = [];
      draftRef.current = next;
      setDraft(next);
      syncHistoryCounts();

      if (textCommitTimerRef.current !== null) {
        window.clearTimeout(textCommitTimerRef.current);
      }
      textCommitTimerRef.current = window.setTimeout(() => {
        textCommitTimerRef.current = null;
        flushPendingBurst();
        syncHistoryCounts();
      }, 450);
    },
    [flushPendingBurst, syncHistoryCounts]
  );

  const handleUndo = useCallback(() => {
    flushPendingBurst();
    if (historyRef.current.past.length === 0) {
      syncHistoryCounts();
      return;
    }
    const previous = historyRef.current.past.pop()!;
    historyRef.current.future.push(cloneSnapshot(draftRef.current));
    historyRef.current.present = cloneSnapshot(previous);
    const nextView = cloneSnapshot(previous);
    draftRef.current = nextView;
    setDraft(nextView);
    syncHistoryCounts();
  }, [flushPendingBurst, syncHistoryCounts]);

  const handleRedo = useCallback(() => {
    flushPendingBurst();
    if (historyRef.current.future.length === 0) {
      syncHistoryCounts();
      return;
    }
    const next = historyRef.current.future.pop()!;
    historyRef.current.past.push(cloneSnapshot(draftRef.current));
    if (historyRef.current.past.length > MAX_UNDO_HISTORY) {
      historyRef.current.past.shift();
    }
    historyRef.current.present = cloneSnapshot(next);
    const nextView = cloneSnapshot(next);
    draftRef.current = nextView;
    setDraft(nextView);
    syncHistoryCounts();
  }, [flushPendingBurst, syncHistoryCounts]);

  // Hydrate state when opening existing or new note
  useEffect(() => {
    const isLockedExisting = Boolean(
      existingNote &&
        ((existingNote.isPrivate && !isPrivateSafeUnlocked) || existingNote.sealedPayload)
    );
    const hydrationKey =
      noteId > 0
        ? `existing:${noteId}:${
            existingNote
              ? existingNote.sealedPayload
                ? 'sealed'
                : existingNote.isPrivate && !isPrivateSafeUnlocked
                ? 'locked'
                : 'ready'
              : 'missing'
          }`
        : `new:${initialType}:${initialNotebookId ?? 'none'}`;

    if (hydratedKeyRef.current === hydrationKey) return;

    if (noteId > 0 && existingNote) {
      hydratedKeyRef.current = hydrationKey;
      currentNoteIdRef.current = existingNote.id;
      setCurrentNoteId(existingNote.id);

      if (isLockedExisting) {
        if (textCommitTimerRef.current !== null) {
          window.clearTimeout(textCommitTimerRef.current);
          textCommitTimerRef.current = null;
        }
        if (autoSaveTimerRef.current !== null) {
          window.clearTimeout(autoSaveTimerRef.current);
          autoSaveTimerRef.current = null;
        }
        pendingBurstBaseRef.current = null;
        activeTextBlockIdRef.current = null;
        setActiveFormats(EMPTY_ACTIVE_FORMATS);
        const lockedPlaceholder = createEmptySnapshot(
          settings.editorFontFamily,
          settings.editorFontSizeSp
        );
        lockedPlaceholder.isPrivate = true;
        historyRef.current = {
          past: [],
          present: cloneSnapshot(lockedPlaceholder),
          future: [],
        };
        draftRef.current = lockedPlaceholder;
        lastSavedSnapshotRef.current = cloneSnapshot(lockedPlaceholder);
        lastKnownRemoteTsRef.current = 0;
        setDraft(lockedPlaceholder);
        setHistoryCounts({ past: 0, future: 0 });
        setShowSketchCanvas(false);
        setEditingSketchBlockId(null);
        setShowColorMenu(false);
        if (existingNote.isPrivate && !isPrivateSafeUnlocked) {
          setShowAuthGate(true);
        }
        return;
      }

      const linkedNb =
        existingNote.notebookId !== null
          ? allNotebooks.find((item) => item.id === existingNote.notebookId)
          : undefined;

      const hydratedBlocks = hydrateBlocksFromNote(existingNote);
      const firstTextBlock = hydratedBlocks.find((b) => b.kind === 'TEXT');
      activeTextBlockIdRef.current = firstTextBlock?.id ?? null;
      setActiveFormats(EMPTY_ACTIVE_FORMATS);

      const initialSnapshot: EditorSnapshot = {
        title: existingNote.title,
        notebookId: linkedNb ? linkedNb.id : existingNote.notebookId,
        notebookName: linkedNb ? linkedNb.name : existingNote.notebookName || 'Uncategorized',
        tagsCsv: existingNote.tagsCsv || '',
        colorHex: linkedNb ? linkedNb.colorHex : existingNote.colorHex || '#FFFFFF',
        isPinned: existingNote.isPinned,
        isFavorite: existingNote.isFavorite,
        isPrivate: existingNote.isPrivate,
        noteFont: existingNote.fontName || settings.editorFontFamily,
        noteFontSize: existingNote.fontSizeSp || settings.editorFontSizeSp,
        blocks: hydratedBlocks,
      };

      if (textCommitTimerRef.current !== null) {
        window.clearTimeout(textCommitTimerRef.current);
        textCommitTimerRef.current = null;
      }
      pendingBurstBaseRef.current = null;
      historyRef.current = {
        past: [],
        present: cloneSnapshot(initialSnapshot),
        future: [],
      };
      draftRef.current = initialSnapshot;
      lastSavedSnapshotRef.current = cloneSnapshot(initialSnapshot);
      lastKnownRemoteTsRef.current = existingNote.updatedTimestamp || 0;
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      setDraft(initialSnapshot);
      setHistoryCounts({ past: 0, future: 0 });

      if (existingNote.isPrivate && !isPrivateSafeUnlocked) {
        setShowAuthGate(true);
      }
    } else if (noteId === 0) {
      hydratedKeyRef.current = hydrationKey;
      currentNoteIdRef.current = 0;
      lastKnownRemoteTsRef.current = 0;
      setCurrentNoteId(0);

      const randomPalette = ['#EDE7F6', '#E3F2FD', '#E8F5E9', '#FFF3E0', '#FCE4EC'];
      const defaultColor =
        settings.defaultNoteColorMode === 'CHOOSE_COLOR'
          ? settings.chosenDefaultColorHex
          : settings.defaultNoteColorMode === 'THEME'
          ? '#EDE7F6'
          : randomPalette[Math.floor(Math.random() * randomPalette.length)];

      const nb = initialNotebookId
        ? allNotebooks.find((item) => item.id === initialNotebookId)
        : undefined;

      const initialSnapshot = createEmptySnapshot(
        settings.editorFontFamily,
        settings.editorFontSizeSp
      );
      initialSnapshot.colorHex = nb ? nb.colorHex : defaultColor;
      initialSnapshot.notebookId = nb ? nb.id : null;
      initialSnapshot.notebookName = nb ? nb.name : 'Uncategorized';

      activeTextBlockIdRef.current = initialSnapshot.blocks[0]?.id ?? null;
      setActiveFormats(EMPTY_ACTIVE_FORMATS);

      if (textCommitTimerRef.current !== null) {
        window.clearTimeout(textCommitTimerRef.current);
        textCommitTimerRef.current = null;
      }
      pendingBurstBaseRef.current = null;
      historyRef.current = {
        past: [],
        present: cloneSnapshot(initialSnapshot),
        future: [],
      };
      draftRef.current = initialSnapshot;
      lastSavedSnapshotRef.current = cloneSnapshot(initialSnapshot);
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      setDraft(initialSnapshot);
      setHistoryCounts({ past: 0, future: 0 });
    }
  }, [
    existingNote,
    noteId,
    initialType,
    initialNotebookId,
    allNotebooks,
    settings.defaultNoteColorMode,
    settings.chosenDefaultColorHex,
    settings.editorFontFamily,
    settings.editorFontSizeSp,
    isPrivateSafeUnlocked,
  ]);

  // Keyboard shortcuts for Undo (Ctrl/Cmd+Z) and Redo (Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y)
  useEffect(() => {
    if (showSketchCanvas || showAuthGate) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if (key === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showSketchCanvas, showAuthGate, handleUndo, handleRedo]);

  const {
    title,
    notebookId,
    tagsCsv,
    colorHex,
    isPinned,
    isFavorite,
    isPrivate,
    noteFont,
    noteFontSize,
    blocks,
  } = draft;

  const canUndo = historyCounts.past > 0;
  const canRedo = historyCounts.future > 0;

  const buildNotePayload = useCallback((): Partial<Note> & { id?: number } => {
    const cur = draftRef.current;

    const cleanBlocks = cur.blocks.filter(
      (b) => b.kind !== 'TEXT' || !isTextBlockEmpty(b)
    );

    const textParts: string[] = [];
    const checklistItems: ChecklistItem[] = [];
    const attachments: NoteAttachment[] = [];
    const sketches: string[] = [];
    const links: SmartCardMeta[] = [];
    const tables: TableData[] = [];
    const codeBlocks: CodeBlock[] = [];

    for (const b of cleanBlocks) {
      switch (b.kind) {
        case 'TEXT':
          textParts.push(b.text);
          break;
        case 'CHECKLIST':
          checklistItems.push(...b.items);
          break;
        case 'ATTACHMENT':
          attachments.push(b.attachment);
          break;
        case 'SKETCH':
          sketches.push(b.dataUrl);
          break;
        case 'LINK':
          links.push(b.link);
          break;
        case 'TABLE':
          tables.push(b.table);
          break;
        case 'CODE':
          codeBlocks.push({ id: b.id, language: b.language, code: b.code });
          break;
      }
    }

    let inferredType: NoteType = 'TEXT';
    if (textParts.length > 0) {
      inferredType = 'TEXT';
    } else if (checklistItems.length > 0) {
      inferredType = 'CHECKLIST';
    } else if (codeBlocks.length > 0) {
      inferredType = 'CODE';
    } else if (tables.length > 0) {
      inferredType = 'TABLE';
    } else if (sketches.length > 0) {
      inferredType = 'SKETCH';
    } else if (links.length > 0) {
      inferredType = 'LINK_BOOKMARK';
    } else if (attachments.length > 0) {
      const mime = (attachments[0].mimeType || '').toLowerCase();
      if (mime.startsWith('image/')) {
        inferredType = 'PHOTO';
      } else if (mime.startsWith('audio/')) {
        inferredType = 'AUDIO';
      } else {
        inferredType = 'FILE';
      }
    }

    return {
      id: currentNoteIdRef.current,
      title: cur.title,
      content: textParts.join('\n\n'),
      type: inferredType,
      notebookId: cur.notebookId,
      notebookName: cur.notebookName,
      tagsCsv: cur.tagsCsv,
      colorHex: cur.colorHex,
      isPinned: cur.isPinned,
      isFavorite: cur.isFavorite,
      isPrivate: cur.isPrivate,
      checklistJson: JSON.stringify(checklistItems),
      attachmentsJson: JSON.stringify(attachments),
      sketchPath: serializeSketchList(sketches),
      smartCardMetaJson: links.length > 0 ? JSON.stringify(links) : null,
      tableDataJson: tables.length > 0 ? JSON.stringify(tables) : null,
      codeBlocksJson: codeBlocks.length > 0 ? JSON.stringify(codeBlocks) : null,
      blocksJson: cleanBlocks.length > 0 ? JSON.stringify(cleanBlocks) : null,
      fontName: cur.noteFont,
      fontSizeSp: cur.noteFontSize,
    };
  }, []);

  const performSave = useCallback(
    (
      showToast: boolean,
      isAutoSave = false,
      conflictBackup?: Note | null
    ): number => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      if (
        activeSavedNoteRef.current?.sealedPayload ||
        existingNoteRef.current?.sealedPayload ||
        ((activeSavedNoteRef.current?.isPrivate ||
          existingNoteRef.current?.isPrivate) &&
          !isPrivateSafeUnlockedRef.current)
      ) {
        return currentNoteIdRef.current;
      }
      if (!isAutoSave) {
        flushPendingBurst();
        syncHistoryCounts();
      }
      const cur = draftRef.current;
      const targetId = currentNoteIdRef.current;
      const hasContent =
        Boolean(cur.title.trim()) ||
        cur.blocks.some((b) => b.kind !== 'TEXT' || !isTextBlockEmpty(b));
      const conflictNote =
        conflictBackup !== undefined ? conflictBackup : remoteConflictRef.current;
      if (!hasContent && targetId === 0) {
        return 0;
      }
      if (isAutoSave && !conflictNote && areSnapshotsEqual(cur, lastSavedSnapshotRef.current)) {
        return targetId;
      }
      const payload = buildNotePayload();
      pendingLocalSaveRef.current = true;
      const savedId = saveNote(payload, {
        skipHistory: isAutoSave && !conflictNote,
        preSaveSnapshot: conflictNote
          ? {
              note: conflictNote,
              summary: 'Remote LAN Version (Conflict Backup)',
            }
          : undefined,
      });
      if (savedId <= 0) {
        pendingLocalSaveRef.current = false;
      }
      if (savedId > 0 && targetId === 0) {
        currentNoteIdRef.current = savedId;
        setCurrentNoteId(savedId);
      }
      lastSavedSnapshotRef.current = cloneSnapshot(cur);
      if (showToast) {
        emitToast(targetId === 0 ? 'Note created' : 'Note saved');
      }
      return savedId;
    },
    [buildNotePayload, emitToast, flushPendingBurst, saveNote, syncHistoryCounts]
  );

  const handleSave = (
    showToast = true,
    conflictBackup?: Note | null
  ): number => performSave(showToast, false, conflictBackup);

  const buildLatestFullNote = useCallback(
    (savedId: number): Note => {
      const base = getNoteById(savedId) || activeSavedNote;
      const payload = buildNotePayload();
      const now = Date.now();
      return {
        id: savedId,
        title: payload.title ?? '',
        content: payload.content ?? '',
        type: (payload.type as NoteType) ?? base?.type ?? 'TEXT',
        notebookId: payload.notebookId ?? null,
        notebookName: payload.notebookName ?? 'Uncategorized',
        tagsCsv: payload.tagsCsv ?? '',
        colorHex: payload.colorHex ?? '#FFFFFF',
        isPinned: Boolean(payload.isPinned),
        isFavorite: Boolean(payload.isFavorite),
        isArchived: base?.isArchived ?? false,
        isPrivate: Boolean(payload.isPrivate),
        isInTrash: base?.isInTrash ?? false,
        trashedTimestamp: base?.trashedTimestamp ?? 0,
        createdTimestamp: base?.createdTimestamp ?? now,
        updatedTimestamp: now,
        checklistJson: payload.checklistJson ?? '[]',
        attachmentsJson: payload.attachmentsJson ?? '[]',
        sketchPath: payload.sketchPath ?? null,
        smartCardMetaJson: payload.smartCardMetaJson ?? null,
        tableDataJson: payload.tableDataJson ?? null,
        codeBlocksJson: payload.codeBlocksJson ?? null,
        blocksJson: payload.blocksJson ?? null,
        fontName: payload.fontName ?? settings.editorFontFamily,
        fontSizeSp: payload.fontSizeSp ?? settings.editorFontSizeSp,
        linkedNoteIds: base?.linkedNoteIds,
      };
    },
    [
      activeSavedNote,
      buildNotePayload,
      getNoteById,
      settings.editorFontFamily,
      settings.editorFontSizeSp,
    ]
  );

  const handleBack = () => {
    const conflict = remoteConflictRef.current;
    setRemoteConflictNote(null);
    performSave(false, false, conflict);
    onBack();
  };

  const handleBackRef = useRef(handleBack);
  handleBackRef.current = handleBack;

  const showAuthGateRef = useRef(showAuthGate);
  showAuthGateRef.current = showAuthGate;
  const performSaveRef = useRef(performSave);
  performSaveRef.current = performSave;
  const applySketchRef = useRef<
    (dataUrl: string, nextPaperStyle: PaperStyle, editingId: string | null) => string
  >(() => '');

  // Real debounced auto-save powered by settings.autoSaveSeconds
  useEffect(() => {
    if (showAuthGate || remoteConflictNote || !hydratedKeyRef.current) return;
    const cur = draftRef.current;
    if (areSnapshotsEqual(cur, lastSavedSnapshotRef.current)) return;
    const hasContent =
      Boolean(cur.title.trim()) ||
      cur.blocks.some((b) => b.kind !== 'TEXT' || b.text.trim().length > 0);
    if (!hasContent && currentNoteIdRef.current === 0) return;

    const delayMs = Math.max(1, settings.autoSaveSeconds || 2) * 1000;
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      if (!showAuthGateRef.current && !remoteConflictRef.current) {
        performSaveRef.current(false, true);
      }
    }, delayMs);

    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [draft, settings.autoSaveSeconds, showAuthGate, remoteConflictNote]);

  // Flush dirty edits if the browser tab is hidden, closed, PrivateSafe locks, or editor unmounts
  useEffect(() => {
    const flushDirtyDraft = () => {
      if (
        showAuthGateRef.current ||
        !hydratedKeyRef.current ||
        ((activeSavedNoteRef.current?.isPrivate ||
          existingNoteRef.current?.isPrivate) &&
          !isPrivateSafeUnlockedRef.current)
      ) {
        return;
      }
      if (showSketchCanvasRef.current && drawingCanvasRef.current) {
        const exported = drawingCanvasRef.current.exportDrawingIfModified();
        if (exported) {
          const savedBlockId = applySketchRef.current(
            exported.dataUrl,
            exported.paperStyle,
            editingSketchBlockIdRef.current
          );
          if (editingSketchBlockIdRef.current === null && savedBlockId) {
            editingSketchBlockIdRef.current = savedBlockId;
            setEditingSketchBlockId(savedBlockId);
          }
        }
      }
      const conflict = remoteConflictRef.current;
      if (!areSnapshotsEqual(draftRef.current, lastSavedSnapshotRef.current) || conflict) {
        performSaveRef.current(false, !conflict, conflict);
        if (conflict) {
          setRemoteConflictNote(null);
        }
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushDirtyDraft();
      }
    };
    const unregisterPreFlush = registerPreFlushHandler(flushDirtyDraft);
    window.addEventListener('pagehide', flushDirtyDraft);
    window.addEventListener('beforeunload', flushDirtyDraft);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      unregisterPreFlush();
      window.removeEventListener('pagehide', flushDirtyDraft);
      window.removeEventListener('beforeunload', flushDirtyDraft);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flushDirtyDraft();
    };
  }, [registerPreFlushHandler]);

  // Re-lock editor immediately when PrivateSafe auto-locks or manual lock triggers
  useEffect(() => {
    const wasUnlocked = prevUnlockedRef.current;
    prevUnlockedRef.current = isPrivateSafeUnlocked;

    if (!isPrivateSafeUnlocked) {
      const isPrivateNote =
        Boolean(activeSavedNote?.isPrivate) ||
        Boolean(existingNote?.isPrivate) ||
        (wasUnlocked && draftRef.current.isPrivate);
      if (isPrivateNote) {
        if (autoSaveTimerRef.current !== null) {
          window.clearTimeout(autoSaveTimerRef.current);
          autoSaveTimerRef.current = null;
        }
        if (textCommitTimerRef.current !== null) {
          window.clearTimeout(textCommitTimerRef.current);
          textCommitTimerRef.current = null;
        }
        const wipedSnapshot = createEmptySnapshot(
          settings.editorFontFamily,
          settings.editorFontSizeSp
        );
        wipedSnapshot.isPrivate = true;
        pendingBurstBaseRef.current = null;
        activeTextBlockIdRef.current = null;
        setActiveFormats(EMPTY_ACTIVE_FORMATS);
        historyRef.current = {
          past: [],
          present: cloneSnapshot(wipedSnapshot),
          future: [],
        };
        draftRef.current = wipedSnapshot;
        lastSavedSnapshotRef.current = cloneSnapshot(wipedSnapshot);
        hydratedKeyRef.current = null;
        setDraft(wipedSnapshot);
        setHistoryCounts({ past: 0, future: 0 });
        setShowSketchCanvas(false);
        setEditingSketchBlockId(null);
        setShowColorMenu(false);
        setShowAuthGate(true);
      }
    } else {
      setShowAuthGate(false);
    }
  }, [
    isPrivateSafeUnlocked,
    activeSavedNote?.isPrivate,
    existingNote?.isPrivate,
    settings.editorFontFamily,
    settings.editorFontSizeSp,
  ]);

  // Refresh clean editor or warn dirty editor when a background LAN update modifies this note
  useEffect(() => {
    if (!activeSavedNote || !hydratedKeyRef.current) return;
    if (activeSavedNote.isPrivate && !isPrivateSafeUnlocked) return;
    const remoteTs = activeSavedNote.updatedTimestamp || 0;
    if (pendingLocalSaveRef.current) {
      pendingLocalSaveRef.current = false;
      lastKnownRemoteTsRef.current = remoteTs;
      return;
    }
    if (lastKnownRemoteTsRef.current > 0 && remoteTs > lastKnownRemoteTsRef.current) {
      lastKnownRemoteTsRef.current = remoteTs;
      const isClean = areSnapshotsEqual(draftRef.current, lastSavedSnapshotRef.current);
      if (isClean) {
        const linkedNb =
          activeSavedNote.notebookId !== null
            ? allNotebooks.find((item) => item.id === activeSavedNote.notebookId)
            : undefined;
        const refreshedBlocks = hydrateBlocksFromNote(activeSavedNote);
        const refreshedSnapshot: EditorSnapshot = {
          title: activeSavedNote.title,
          notebookId: linkedNb ? linkedNb.id : activeSavedNote.notebookId,
          notebookName: linkedNb ? linkedNb.name : activeSavedNote.notebookName || 'Uncategorized',
          tagsCsv: activeSavedNote.tagsCsv || '',
          colorHex: linkedNb ? linkedNb.colorHex : activeSavedNote.colorHex || '#FFFFFF',
          isPinned: activeSavedNote.isPinned,
          isFavorite: activeSavedNote.isFavorite,
          isPrivate: activeSavedNote.isPrivate,
          noteFont: activeSavedNote.fontName || settings.editorFontFamily,
          noteFontSize: activeSavedNote.fontSizeSp || settings.editorFontSizeSp,
          blocks: refreshedBlocks,
        };
        pendingBurstBaseRef.current = null;
        historyRef.current = {
          past: [],
          present: cloneSnapshot(refreshedSnapshot),
          future: [],
        };
        draftRef.current = refreshedSnapshot;
        lastSavedSnapshotRef.current = cloneSnapshot(refreshedSnapshot);
        setDraft(refreshedSnapshot);
        setHistoryCounts({ past: 0, future: 0 });
        setRemoteConflictNote(null);
        emitToast('Note updated from LAN sync');
      } else {
        setRemoteConflictNote(activeSavedNote);
        emitToast('This note was updated on another device — choose how to resolve');
      }
    } else if (lastKnownRemoteTsRef.current === 0 && remoteTs > 0) {
      lastKnownRemoteTsRef.current = remoteTs;
    }
  }, [
    activeSavedNote,
    allNotebooks,
    isPrivateSafeUnlocked,
    settings.editorFontFamily,
    settings.editorFontSizeSp,
    emitToast,
  ]);

  useEffect(() => {
    return registerBackHandler(() => {
      if (showMovePrivateAuth) {
        setShowMovePrivateAuth(false);
        return true;
      }
      if (showAuthGate) {
        onBack();
        return true;
      }
      if (showSketchCanvas) {
        const exported = drawingCanvasRef.current?.exportDrawingIfModified();
        if (exported) {
          applySketchRef.current(
            exported.dataUrl,
            exported.paperStyle,
            editingSketchBlockIdRef.current
          );
          emitToast('Sketch saved to note');
        }
        setShowSketchCanvas(false);
        setEditingSketchBlockId(null);
        return true;
      }
      if (showColorMenu) {
        setShowColorMenu(false);
        return true;
      }
      handleBackRef.current();
      return true;
    });
  }, [
    registerBackHandler,
    showMovePrivateAuth,
    showAuthGate,
    showSketchCanvas,
    showColorMenu,
    onBack,
    emitToast,
  ]);

  const insertBlocksAtCursor = useCallback(
    (newBlocks: NoteBlock[]) => {
      if (newBlocks.length === 0) return;

      const curList = draftRef.current.blocks;
      const activeId = activeTextBlockIdRef.current;
      let targetIdx = activeId
        ? curList.findIndex((b) => b.id === activeId && b.kind === 'TEXT')
        : -1;
      if (targetIdx === -1) {
        for (let i = curList.length - 1; i >= 0; i--) {
          if (curList[i].kind === 'TEXT') {
            targetIdx = i;
            break;
          }
        }
      }

      const targetBlock = targetIdx >= 0 ? curList[targetIdx] : undefined;
      const editorHandle =
        targetBlock && targetBlock.kind === 'TEXT'
          ? richEditorRefs.current.get(targetBlock.id)
          : undefined;
      const splitResult = editorHandle ? editorHandle.splitAtCursor() : null;

      let nextTrailingTextId: string | null = null;

      applyDraftChange((prev) => {
        const list = prev.blocks;
        const idx = targetBlock
          ? list.findIndex((b) => b.id === targetBlock.id && b.kind === 'TEXT')
          : -1;

        if (idx === -1) {
          const trailing = makeTextBlock('');
          nextTrailingTextId = trailing.id;
          return {
            ...prev,
            blocks: normalizeBlocks([...list, ...newBlocks, trailing]),
          };
        }

        const target = list[idx];
        if (target.kind !== 'TEXT') return prev;

        const beforeText = splitResult
          ? splitResult.beforeText
          : target.text;
        const beforeHtml = splitResult
          ? splitResult.beforeHtml
          : getBlockRichHtml(target);
        const afterText = splitResult ? splitResult.afterText : '';
        const afterHtml = splitResult ? splitResult.afterHtml : '';

        const replacement: NoteBlock[] = [];
        if (beforeText.trim().length > 0 || hasRichHtmlContent(beforeHtml)) {
          replacement.push({
            ...target,
            text: beforeText,
            html: beforeHtml || undefined,
          });
        }
        replacement.push(...newBlocks);

        if (afterText.trim().length > 0 || hasRichHtmlContent(afterHtml)) {
          const afterBlock = makeTextBlock(afterText, afterHtml);
          nextTrailingTextId = afterBlock.id;
          replacement.push(afterBlock);
        } else {
          const nextBlock = list[idx + 1];
          if (nextBlock && nextBlock.kind === 'TEXT') {
            nextTrailingTextId = nextBlock.id;
          } else {
            const trailing = makeTextBlock('');
            nextTrailingTextId = trailing.id;
            replacement.push(trailing);
          }
        }

        const nextList = [
          ...list.slice(0, idx),
          ...replacement,
          ...list.slice(idx + 1),
        ];

        return {
          ...prev,
          blocks: normalizeBlocks(nextList),
        };
      }, 'immediate');

      if (nextTrailingTextId) {
        activeTextBlockIdRef.current = nextTrailingTextId;
      }
      setActiveFormats(EMPTY_ACTIVE_FORMATS);
    },
    [applyDraftChange]
  );

  const applySketchToDraftAndPersistBlob = useCallback(
    (
      dataUrl: string,
      nextPaperStyle: PaperStyle,
      editingId: string | null
    ): string => {
      const targetBlockId = editingId || crypto.randomUUID();
      if (editingId) {
        applyDraftChange(
          (prev) => ({
            ...prev,
            blocks: prev.blocks.map((b) =>
              b.id === editingId && b.kind === 'SKETCH'
                ? { ...b, dataUrl, paperStyle: nextPaperStyle }
                : b
            ),
          }),
          'immediate'
        );
      } else {
        insertBlocksAtCursor([
          {
            id: targetBlockId,
            kind: 'SKETCH',
            dataUrl,
            paperStyle: nextPaperStyle,
          },
        ]);
      }

      const parsed = dataUrlToBytes(dataUrl);
      if (parsed) {
        void saveAttachmentBlob(parsed.bytes, 'image/png')
          .then((storedUri) => {
            const upgradeSnapshot = (snap: EditorSnapshot): EditorSnapshot => {
              let changed = false;
              const nextBlocks = snap.blocks.map((b) => {
                if (
                  b.id === targetBlockId &&
                  b.kind === 'SKETCH' &&
                  b.dataUrl === dataUrl
                ) {
                  changed = true;
                  return { ...b, dataUrl: storedUri, paperStyle: nextPaperStyle };
                }
                return b;
              });
              return changed ? { ...snap, blocks: nextBlocks } : snap;
            };
            draftRef.current = upgradeSnapshot(draftRef.current);
            lastSavedSnapshotRef.current = upgradeSnapshot(
              lastSavedSnapshotRef.current
            );
            if (pendingBurstBaseRef.current) {
              pendingBurstBaseRef.current = upgradeSnapshot(
                pendingBurstBaseRef.current
              );
            }
            historyRef.current = {
              past: historyRef.current.past.map(upgradeSnapshot),
              present: upgradeSnapshot(historyRef.current.present),
              future: historyRef.current.future.map(upgradeSnapshot),
            };
            setDraft((prev) => upgradeSnapshot(prev));
          })
          .catch(() => {
            // Keep inline data URL; NotesContext background migration will retry on next commit
          });
      }

      return targetBlockId;
    },
    [applyDraftChange, insertBlocksAtCursor]
  );
  applySketchRef.current = applySketchToDraftAndPersistBlob;

  const removeBlock = useCallback(
    (blockId: string) => {
      applyDraftChange(
        (prev) => ({
          ...prev,
          blocks: normalizeBlocks(prev.blocks.filter((b) => b.id !== blockId)),
        }),
        'immediate'
      );
    },
    [applyDraftChange]
  );

  const getTargetTextBlockId = useCallback((): string | null => {
    const curBlocks = draftRef.current.blocks;
    const activeId = activeTextBlockIdRef.current;
    const foundActive = curBlocks.find(
      (b) => b.id === activeId && b.kind === 'TEXT'
    );
    if (foundActive) return foundActive.id;
    for (let i = curBlocks.length - 1; i >= 0; i--) {
      if (curBlocks[i].kind === 'TEXT') {
        return curBlocks[i].id;
      }
    }
    return null;
  }, []);

  const handleFormatAction = (command: RichFormatCommand) => {
    const targetBlockId = getTargetTextBlockId();
    if (!targetBlockId) return;
    activeTextBlockIdRef.current = targetBlockId;
    const handle = richEditorRefs.current.get(targetBlockId);
    if (!handle) return;
    handle.execCommand(command);
  };

  const handleFilesSelected = async (
    e: React.ChangeEvent<HTMLInputElement>,
    kindLabel: string,
    fallbackMime: string
  ) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const addedBlocks: NoteBlock[] = [];
    try {
      for (const file of Array.from(files)) {
        const resolvedMime = file.type || fallbackMime;
        const uriOrPath = await saveAttachmentBlob(file, resolvedMime);
        addedBlocks.push({
          id: crypto.randomUUID(),
          kind: 'ATTACHMENT',
          attachment: {
            id: crypto.randomUUID(),
            name: file.name,
            uriOrPath,
            mimeType: resolvedMime,
            sizeBytes: file.size,
            addedTimestamp: Date.now(),
          },
        });
      }
      if (addedBlocks.length > 0) {
        insertBlocksAtCursor(addedBlocks);
        emitToast(`Added ${addedBlocks.length} ${kindLabel}`);
      }
    } catch (err) {
      if (addedBlocks.length > 0) {
        insertBlocksAtCursor(addedBlocks);
      }
      const msg = err instanceof Error ? err.message : '';
      emitToast(msg || 'Failed to save attachment to device storage');
    } finally {
      e.target.value = '';
    }
  };

  const handleAddSketch = () => {
    setEditingSketchBlockId(null);
    setShowSketchCanvas(true);
  };

  const handleAddTable = () => {
    insertBlocksAtCursor([
      {
        id: crypto.randomUUID(),
        kind: 'TABLE',
        table: {
          rows: 2,
          cols: 2,
          cells: [
            ['', ''],
            ['', ''],
          ],
        },
      },
    ]);
    emitToast('Table added');
  };

  const handleAddChecklist = () => {
    const targetId = getTargetTextBlockId();
    const selectedText = targetId
      ? (richEditorRefs.current.get(targetId)?.getSelectedText() || '').trim()
      : '';
    const firstItemId = crypto.randomUUID();
    pendingFocusBlockIdRef.current = firstItemId;
    insertBlocksAtCursor([
      {
        id: crypto.randomUUID(),
        kind: 'CHECKLIST',
        items: [
          {
            id: firstItemId,
            text: selectedText,
            isChecked: false,
            indentLevel: 0,
          },
        ],
      },
    ]);
  };

  const handleAddCodeBlock = () => {
    const targetId = getTargetTextBlockId();
    const selectedText = targetId
      ? (richEditorRefs.current.get(targetId)?.getSelectedText() || '')
      : '';
    const blockId = crypto.randomUUID();
    pendingFocusBlockIdRef.current = blockId;
    insertBlocksAtCursor([
      {
        id: blockId,
        kind: 'CODE',
        language: 'javascript',
        code: selectedText,
      },
    ]);
    emitToast('Code block added');
  };

  const handleAddLink = () => {
    insertBlocksAtCursor([
      {
        id: crypto.randomUUID(),
        kind: 'LINK',
        link: {
          url: '',
          title: '',
          description: '',
          category: 'Bookmark',
        },
      },
    ]);
    emitToast('Link card added');
  };

  const updateTableCell = (blockId: string, r: number, c: number, val: string) => {
    applyDraftChange(
      (prev) => ({
        ...prev,
        blocks: prev.blocks.map((b) =>
          b.id === blockId && b.kind === 'TABLE'
            ? {
                ...b,
                table: {
                  ...b.table,
                  cells: b.table.cells.map((row, ri) =>
                    ri === r ? row.map((cell, ci) => (ci === c ? val : cell)) : row
                  ),
                },
              }
            : b
        ),
      }),
      'coalesce'
    );
  };

  const addTableRow = (blockId: string) => {
    applyDraftChange(
      (prev) => ({
        ...prev,
        blocks: prev.blocks.map((b) =>
          b.id === blockId && b.kind === 'TABLE'
            ? {
                ...b,
                table: {
                  rows: b.table.rows + 1,
                  cols: b.table.cols,
                  cells: [...b.table.cells, Array(b.table.cols).fill('')],
                },
              }
            : b
        ),
      }),
      'immediate'
    );
  };

  const addTableCol = (blockId: string) => {
    applyDraftChange(
      (prev) => ({
        ...prev,
        blocks: prev.blocks.map((b) =>
          b.id === blockId && b.kind === 'TABLE'
            ? {
                ...b,
                table: {
                  rows: b.table.rows,
                  cols: b.table.cols + 1,
                  cells: b.table.cells.map((row) => [...row, '']),
                },
              }
            : b
        ),
      }),
      'immediate'
    );
  };

  const removeTableRow = (blockId: string) => {
    applyDraftChange(
      (prev) => ({
        ...prev,
        blocks: prev.blocks.map((b) => {
          if (b.id !== blockId || b.kind !== 'TABLE' || b.table.rows <= 1) return b;
          return {
            ...b,
            table: {
              rows: b.table.rows - 1,
              cols: b.table.cols,
              cells: b.table.cells.slice(0, -1),
            },
          };
        }),
      }),
      'immediate'
    );
  };

  const removeTableCol = (blockId: string) => {
    applyDraftChange(
      (prev) => ({
        ...prev,
        blocks: prev.blocks.map((b) => {
          if (b.id !== blockId || b.kind !== 'TABLE' || b.table.cols <= 1) return b;
          return {
            ...b,
            table: {
              rows: b.table.rows,
              cols: b.table.cols - 1,
              cells: b.table.cells.map((row) => row.slice(0, -1)),
            },
          };
        }),
      }),
      'immediate'
    );
  };

  const selectedNotebook = useMemo(
    () =>
      notebookId !== null
        ? allNotebooks.find((item) => item.id === notebookId)
        : undefined,
    [allNotebooks, notebookId]
  );

  const effectiveColorHex = selectedNotebook ? selectedNotebook.colorHex : colorHex;
  const surfaceColor = resolveNoteCardSurface(effectiveColorHex, isDarkTheme);

  const isLockedPrivateView =
    showAuthGate ||
    ((Boolean(activeSavedNote?.isPrivate) ||
      Boolean(existingNote?.isPrivate) ||
      draft.isPrivate) &&
      !isPrivateSafeUnlocked);

  if (isLockedPrivateView) {
    const isUnsetOnLanClient = !settings.privateSafePasscode && isLanClient;
    return (
      <div className="flex h-full flex-col bg-[#F8F6FC] dark:bg-[#0F0C1B] text-[#1C1833] dark:text-[#F0EBF9]">
        <header className="flex items-center gap-2 border-b border-[#E0D7F4] dark:border-[#362F4A] bg-white dark:bg-[#18132B] px-3 sm:px-4 py-3">
          <button
            type="button"
            onClick={onBack}
            className="rounded-xl p-2 hover:bg-black/5 dark:hover:bg-white/10"
            aria-label="Back"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <span className="font-display text-sm font-semibold">PrivateSafe Note</span>
        </header>

        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <Lock className="h-12 w-12 text-[#7C4DFF]/50 mb-3" />
          <h2 className="font-display text-base font-bold">
            {isUnsetOnLanClient ? 'PrivateSafe Passcode Not Set' : 'PrivateSafe Locked'}
          </h2>
          <p className="mt-1 max-w-sm text-sm text-[#4A4458] dark:text-[#C8C0DD]">
            {isUnsetOnLanClient
              ? 'Set a PrivateSafe PIN on the host device to unlock and view private notes.'
              : 'Authenticate to view or edit this private note.'}
          </p>
          {!isUnsetOnLanClient && (
            <button
              type="button"
              onClick={() => setShowAuthGate(true)}
              className="mt-4 rounded-xl bg-[#673AB7] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#5E35B1]"
            >
              Unlock PrivateSafe
            </button>
          )}
        </div>

        {showAuthGate && !isUnsetOnLanClient && (
          <PrivateSafeAuthDialog
            isSetPasscodeMode={!settings.privateSafePasscode}
            onConfirm={async (code) => {
              if (!settings.privateSafePasscode) {
                if (isLanClient) {
                  emitToast('PrivateSafe passcode must be set on the host device');
                  return false;
                }
                const setOk = await setPrivateSafePasscode(code);
                if (setOk) {
                  setShowAuthGate(false);
                }
                return setOk;
              }
              const ok = await unlockPrivateSafeAndWait(code);
              if (ok) setShowAuthGate(false);
              return ok;
            }}
            onDismiss={() => {
              setShowAuthGate(false);
              onBack();
            }}
          />
        )}
      </div>
    );
  }

  if (showSketchCanvas) {
    const editingBlock = editingSketchBlockId
      ? blocks.find((b) => b.id === editingSketchBlockId && b.kind === 'SKETCH')
      : undefined;
    const initialSketchUrl =
      editingBlock && editingBlock.kind === 'SKETCH' ? editingBlock.dataUrl : null;
    const initialPaperStyle: PaperStyle =
      editingBlock && editingBlock.kind === 'SKETCH' && editingBlock.paperStyle
        ? editingBlock.paperStyle
        : 'BLANK';

    return (
      <DrawingCanvas
        ref={drawingCanvasRef}
        initialImageDataUrl={initialSketchUrl}
        initialPaperStyle={initialPaperStyle}
        onSaveDrawing={(dataUrl, nextPaperStyle) => {
          const editingId = editingSketchBlockIdRef.current;
          applySketchToDraftAndPersistBlob(dataUrl, nextPaperStyle, editingId);
          setShowSketchCanvas(false);
          setEditingSketchBlockId(null);
          emitToast('Sketch saved to note');
        }}
        onCancel={() => {
          setShowSketchCanvas(false);
          setEditingSketchBlockId(null);
        }}
      />
    );
  }

  const focusLastTextBlock = () => {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      if (b.kind === 'TEXT') {
        activeTextBlockIdRef.current = b.id;
        richEditorRefs.current.get(b.id)?.focus(true);
        break;
      }
    }
  };

  return (
    <div
      style={{ backgroundColor: surfaceColor }}
      className="flex h-full flex-col text-[#1C1833] dark:text-[#F0EBF9] transition-colors"
    >
      {/* Top App Bar */}
      <header className="relative flex flex-wrap items-center justify-between gap-2 border-b border-black/10 dark:border-white/10 px-3 sm:px-4 py-2.5 sm:py-3">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={handleBack}
            className="rounded-xl p-2 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
            title="Save and Back"
            aria-label="Save and Back"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <span className="font-display text-sm font-semibold truncate">
            {title.trim() || 'New Note'}
          </span>
        </div>

        <div className="flex w-full sm:w-auto flex-wrap items-center justify-between sm:justify-end gap-1">
          <div className="flex items-center gap-0.5 rounded-xl border border-black/10 dark:border-white/15 bg-white/50 dark:bg-black/20 p-0.5 mr-0.5">
            <button
              type="button"
              onClick={handleUndo}
              disabled={!canUndo}
              className="rounded-lg p-1.5 hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-35 disabled:pointer-events-none transition-opacity"
              title="Undo (Ctrl+Z)"
              aria-label="Undo"
            >
              <Undo2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={!canRedo}
              className="rounded-lg p-1.5 hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-35 disabled:pointer-events-none transition-opacity"
              title="Redo (Ctrl+Y)"
              aria-label="Redo"
            >
              <Redo2 className="h-4 w-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              applyDraftChange((prev) => ({ ...prev, isPinned: !prev.isPinned }), 'immediate')
            }
            className={`rounded-xl p-2 hover:bg-black/5 dark:hover:bg-white/10 ${
              isPinned ? 'text-[#673AB7] dark:text-[#B388FF]' : ''
            }`}
            title={isPinned ? 'Unpin' : 'Pin Note'}
          >
            <Pin className={`h-4 w-4 ${isPinned ? 'fill-current' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() =>
              applyDraftChange(
                (prev) => ({ ...prev, isFavorite: !prev.isFavorite }),
                'immediate'
              )
            }
            className="rounded-xl p-2 hover:bg-black/5 dark:hover:bg-white/10"
            title={isFavorite ? 'Remove favorite' : 'Mark favorite'}
          >
            <Star
              className={`h-4 w-4 ${
                isFavorite ? 'fill-amber-400 text-amber-500' : ''
              }`}
            />
          </button>

          {!selectedNotebook && (
            <div className="sm:relative">
              <button
                type="button"
                onClick={() => setShowColorMenu((v) => !v)}
                className="rounded-xl p-2 hover:bg-black/5 dark:hover:bg-white/10"
                title="Note Color"
              >
                <Palette className="h-4 w-4" />
              </button>
              {showColorMenu && (
                <>
                  <div
                    className="fixed inset-0 z-20"
                    onClick={() => setShowColorMenu(false)}
                    aria-hidden="true"
                  />
                  <div className="absolute left-3 right-3 top-full mt-1.5 mx-auto w-fit max-w-[calc(100vw-1.5rem)] sm:left-auto sm:right-0 sm:top-10 sm:mt-0 sm:w-48 z-30 grid grid-cols-5 gap-2 rounded-xl border border-[#E0D7F4] dark:border-[#362F4A] bg-white dark:bg-[#1E1835] p-3 shadow-xl">
                    {NOTE_COLORS_LIGHT.map((swatch) => (
                      <button
                        key={swatch.hex}
                        type="button"
                        onClick={() => {
                          applyDraftChange(
                            (prev) => ({ ...prev, colorHex: swatch.hex }),
                            'immediate'
                          );
                          setShowColorMenu(false);
                        }}
                        style={{ backgroundColor: swatch.hex }}
                        className={`h-7 w-7 rounded-full border ${
                          colorHex.toUpperCase() === swatch.hex
                            ? 'ring-2 ring-[#7C4DFF] border-[#7C4DFF]'
                            : 'border-black/15'
                        }`}
                        title={swatch.name}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              const next = editorMode === 'BASIC' ? 'ADVANCED' : 'BASIC';
              setEditorMode(next);
              emitToast(`Switched to ${next} Editor`);
            }}
            className="flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/10"
            title="Toggle Basic / Advanced Editor"
          >
            <Code2 className="h-4 w-4" />
            <span className="hidden sm:inline">{editorMode}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const id = handleSave(false);
              if (id > 0) onOpenHistory(id);
              else emitToast('Save the note first to view history');
            }}
            className="rounded-xl p-2 hover:bg-black/5 dark:hover:bg-white/10"
            title="Version History"
          >
            <History className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              const id = handleSave(false);
              if (id > 0) onOpenInfo(buildLatestFullNote(id));
              else emitToast('Save the note first to view note info');
            }}
            className="rounded-xl p-2 hover:bg-black/5 dark:hover:bg-white/10"
            title="Note Info"
          >
            <Info className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              const id = handleSave(false);
              if (id > 0) onExportNote(buildLatestFullNote(id));
              else emitToast('Save the note first to export');
            }}
            className="rounded-xl p-2 hover:bg-black/5 dark:hover:bg-white/10"
            title="Export Note"
          >
            <Download className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              const conflict = remoteConflictRef.current;
              setRemoteConflictNote(null);
              handleSave(true, conflict);
            }}
            className="ml-1 flex items-center gap-1.5 rounded-xl bg-[#673AB7] hover:bg-[#5E35B1] px-3.5 py-1.5 text-xs font-semibold text-white"
          >
            <Check className="h-4 w-4" />
            <span>Save</span>
          </button>
        </div>
      </header>

      {remoteConflictNote && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/50 px-3 sm:px-6 py-2.5 text-xs text-amber-900 dark:text-amber-200"
        >
          <span className="font-semibold">
            Updated on another device while you were editing. Auto-save is paused until you choose:
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const remote = remoteConflictNote;
                const linkedNb =
                  remote.notebookId !== null
                    ? allNotebooks.find((item) => item.id === remote.notebookId)
                    : undefined;
                const refreshedBlocks = hydrateBlocksFromNote(remote);
                const refreshedSnapshot: EditorSnapshot = {
                  title: remote.title,
                  notebookId: linkedNb ? linkedNb.id : remote.notebookId,
                  notebookName: linkedNb ? linkedNb.name : remote.notebookName || 'Uncategorized',
                  tagsCsv: remote.tagsCsv || '',
                  colorHex: linkedNb ? linkedNb.colorHex : remote.colorHex || '#FFFFFF',
                  isPinned: remote.isPinned,
                  isFavorite: remote.isFavorite,
                  isPrivate: remote.isPrivate,
                  noteFont: remote.fontName || settings.editorFontFamily,
                  noteFontSize: remote.fontSizeSp || settings.editorFontSizeSp,
                  blocks: refreshedBlocks,
                };
                pendingBurstBaseRef.current = null;
                historyRef.current = {
                  past: [],
                  present: cloneSnapshot(refreshedSnapshot),
                  future: [],
                };
                draftRef.current = refreshedSnapshot;
                lastSavedSnapshotRef.current = cloneSnapshot(refreshedSnapshot);
                setDraft(refreshedSnapshot);
                setHistoryCounts({ past: 0, future: 0 });
                setRemoteConflictNote(null);
                emitToast('Loaded remote version');
              }}
              className="rounded-lg border border-amber-400 dark:border-amber-600 bg-white dark:bg-[#1E1835] px-2.5 py-1 font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/40"
            >
              Load Remote Version
            </button>
            <button
              type="button"
              onClick={() => {
                const remote = remoteConflictNote;
                saveNote(
                  {
                    ...remote,
                    id: 0,
                    title: `${remote.title.trim() || 'Untitled'} (Remote Copy)`,
                    updatedTimestamp: Date.now(),
                  },
                  { skipHistory: true }
                );
                setRemoteConflictNote(null);
                handleSave(true, null);
                emitToast('Saved remote version as a copy and kept yours');
              }}
              className="rounded-lg bg-[#673AB7] px-2.5 py-1 font-semibold text-white hover:bg-[#5E35B1]"
            >
              Keep Mine & Copy Remote
            </button>
            <button
              type="button"
              onClick={() => {
                const conflict = remoteConflictRef.current;
                setRemoteConflictNote(null);
                handleSave(true, conflict);
              }}
              className="rounded-lg border border-amber-400 dark:border-amber-600 px-2.5 py-1 font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/40"
            >
              Overwrite Remote
            </button>
          </div>
        </div>
      )}

      {/* Metadata Controls Row */}
      <div className="flex flex-wrap items-center gap-2 border-b border-black/10 dark:border-white/10 px-3 sm:px-6 py-2.5 text-xs">
        <label
          style={
            selectedNotebook
              ? { borderColor: `${selectedNotebook.colorHex}80` }
              : undefined
          }
          className="flex items-center gap-1.5 rounded-lg border border-black/10 dark:border-white/15 bg-white/60 dark:bg-black/20 px-2.5 py-1.5 max-w-full min-w-0"
        >
          <Folder
            className="h-3.5 w-3.5 shrink-0"
            style={{
              color: selectedNotebook
                ? resolveAccentForText(selectedNotebook.colorHex, isDarkTheme)
                : '#7C4DFF',
            }}
          />
          <select
            value={notebookId ?? ''}
            onChange={(e) => {
              const id = e.target.value ? Number(e.target.value) : null;
              const found = allNotebooks.find((n) => n.id === id);
              applyDraftChange(
                (prev) => ({
                  ...prev,
                  notebookId: id,
                  notebookName: found ? found.name : 'Uncategorized',
                  colorHex: found ? found.colorHex : '#FFFFFF',
                }),
                'immediate'
              );
            }}
            className="bg-transparent font-medium focus:outline-none max-w-[140px] sm:max-w-[200px] truncate"
          >
            <option value="" className="text-black">
              Uncategorized
            </option>
            {allNotebooks.map((nb) => (
              <option key={nb.id} value={nb.id} className="text-black">
                {nb.name}
              </option>
            ))}
          </select>
        </label>

        <div className="flex items-center gap-1.5 rounded-lg border border-black/10 dark:border-white/15 bg-white/60 dark:bg-black/20 px-2.5 py-1.5 flex-1 min-w-[140px] max-w-full sm:max-w-xs">
          <TagIcon className="h-3.5 w-3.5 text-[#7C4DFF] shrink-0" />
          <input
            type="text"
            value={tagsCsv}
            onChange={(e) =>
              applyDraftChange(
                (prev) => ({ ...prev, tagsCsv: e.target.value }),
                'coalesce'
              )
            }
            placeholder="Tags (comma-separated)..."
            className="w-full min-w-0 bg-transparent focus:outline-none placeholder:text-[#4A4458]/60 dark:placeholder:text-[#C8C0DD]/60"
          />
        </div>

        <button
          type="button"
          onClick={() => {
            const next = !isPrivate;
            if (next && isLanClient && !settings.privateSafePasscode) {
              emitToast('PrivateSafe passcode must be set on the host device');
              return;
            }
            if (next && !isPrivateSafeUnlocked) {
              setShowMovePrivateAuth(true);
              return;
            }
            applyDraftChange((prev) => ({ ...prev, isPrivate: next }), 'immediate');
            emitToast(next ? 'Moved to PrivateSafe' : 'Removed from PrivateSafe');
          }}
          className={`ml-auto shrink-0 flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-semibold transition-colors ${
            isPrivate
              ? 'border-[#7C4DFF] bg-[#EDE7F6] dark:bg-[#282046] text-[#311B92] dark:text-[#EDE7F6]'
              : 'border-black/10 dark:border-white/15 bg-white/60 dark:bg-black/20'
          }`}
        >
          {isPrivate ? (
            <Lock className="h-3.5 w-3.5 text-[#7C4DFF]" />
          ) : (
            <LockOpen className="h-3.5 w-3.5" />
          )}
          <span>{isPrivate ? 'PrivateSafe' : 'Public'}</span>
        </button>
      </div>

      {/* Main Editor Workspace */}
      <div
        className="flex-1 overflow-y-auto px-4 sm:px-8 py-5 cursor-text"
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            focusLastTextBlock();
          }
        }}
      >
        <div
          className="mx-auto max-w-4xl space-y-3"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              focusLastTextBlock();
            }
          }}
        >
          {/* Title */}
          <input
            type="text"
            value={title}
            onChange={(e) =>
              applyDraftChange(
                (prev) => ({ ...prev, title: e.target.value }),
                'coalesce'
              )
            }
            placeholder="Note Title"
            style={{ fontFamily: getCssFontFamily(noteFont) }}
            className="w-full bg-transparent text-2xl sm:text-3xl font-bold tracking-tight placeholder:text-[#4A4458]/40 dark:placeholder:text-[#C8C0DD]/40 focus:outline-none"
          />

          {/* Ordered Interleaved Text & Embedded Blocks */}
          {blocks.map((block, blockIdx) => {
            const isOnlyBlock = blocks.length === 1;
            const isLastBlock = blockIdx === blocks.length - 1;

            if (block.kind === 'TEXT') {
              return (
                <div key={block.id}>
                  <RichTextBlockEditor
                    text={block.text}
                    html={block.html}
                    placeholder={
                      isOnlyBlock
                        ? 'Start typing your note here...'
                        : isLastBlock
                        ? 'Continue writing...'
                        : 'Write text here...'
                    }
                    fontFamily={getCssFontFamily(noteFont)}
                    fontSizePx={noteFontSize}
                    spellCheck={settings.spellCheckEnabled}
                    registerHandle={(handle) => {
                      if (handle) {
                        richEditorRefs.current.set(block.id, handle);
                      } else {
                        richEditorRefs.current.delete(block.id);
                      }
                    }}
                    onFocusTrack={(formats) => {
                      activeTextBlockIdRef.current = block.id;
                      setActiveFormats(formats);
                    }}
                    onActiveFormatsChange={(formats) => {
                      if (activeTextBlockIdRef.current === block.id) {
                        setActiveFormats(formats);
                      }
                    }}
                    onChange={(nextText, nextHtml) => {
                      activeTextBlockIdRef.current = block.id;
                      applyDraftChange(
                        (prev) => ({
                          ...prev,
                          blocks: prev.blocks.map((b) =>
                            b.id === block.id && b.kind === 'TEXT'
                              ? {
                                  ...b,
                                  text: nextText,
                                  html: nextHtml || undefined,
                                }
                              : b
                          ),
                        }),
                        'coalesce'
                      );
                    }}
                  />
                </div>
              );
            }

            if (block.kind === 'ATTACHMENT') {
              const att = block.attachment;
              const isPdf = isPdfAttachment(att);

              if (isPdf) {
                return (
                  <PdfAttachmentCard
                    key={block.id}
                    attachment={att}
                    onDownload={() => void downloadNoteAttachment(att, emitToast)}
                    onRemove={() => removeBlock(block.id)}
                  />
                );
              }

              return (
                <ResolvedMediaAttachmentCard
                  key={block.id}
                  attachment={att}
                  onDownload={() => void downloadNoteAttachment(att, emitToast)}
                  onRemove={() => removeBlock(block.id)}
                />
              );
            }

            if (block.kind === 'SKETCH') {
              return (
                <SketchBlockCard
                  key={block.id}
                  dataUrl={block.dataUrl}
                  paperStyle={block.paperStyle}
                  onEdit={() => {
                    setEditingSketchBlockId(block.id);
                    setShowSketchCanvas(true);
                  }}
                  onRemove={() => removeBlock(block.id)}
                />
              );
            }

            if (block.kind === 'CHECKLIST') {
              return (
                <div
                  key={block.id}
                  className="rounded-2xl border border-black/10 dark:border-white/15 bg-white/60 dark:bg-black/20 p-4 space-y-2"
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-bold text-[#673AB7] dark:text-[#D1C4E9] tabular-nums">
                      Checklist ({block.items.filter((i) => i.isChecked).length}/
                      {block.items.length})
                    </span>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          applyDraftChange(
                            (prev) => ({
                              ...prev,
                              blocks: prev.blocks.map((b) =>
                                b.id === block.id && b.kind === 'CHECKLIST'
                                  ? {
                                      ...b,
                                      items: [
                                        ...b.items,
                                        {
                                          id: crypto.randomUUID(),
                                          text: '',
                                          isChecked: false,
                                          indentLevel: 0,
                                        },
                                      ],
                                    }
                                  : b
                              ),
                            }),
                            'immediate'
                          )
                        }
                        className="flex items-center gap-1 text-xs font-semibold text-[#673AB7] dark:text-[#D1C4E9] hover:underline"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add item</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => removeBlock(block.id)}
                        className="flex items-center gap-1 text-xs font-semibold text-red-600 dark:text-red-400 hover:underline"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>

                  {block.items.map((item, idx) => (
                    <div
                      key={item.id}
                      style={{ paddingLeft: `${item.indentLevel * 20}px` }}
                      className="flex items-center gap-2"
                    >
                      <input
                        type="checkbox"
                        checked={item.isChecked}
                        onChange={(e) =>
                          applyDraftChange(
                            (prev) => ({
                              ...prev,
                              blocks: prev.blocks.map((b) =>
                                b.id === block.id && b.kind === 'CHECKLIST'
                                  ? {
                                      ...b,
                                      items: b.items.map((c, i) =>
                                        i === idx
                                          ? { ...c, isChecked: e.target.checked }
                                          : c
                                      ),
                                    }
                                  : b
                              ),
                            }),
                            'immediate'
                          )
                        }
                        className="h-4 w-4 rounded accent-[#673AB7]"
                      />
                      <input
                        ref={(el) => {
                          if (el && pendingFocusBlockIdRef.current === item.id) {
                            pendingFocusBlockIdRef.current = null;
                            requestAnimationFrame(() => el.focus());
                          }
                        }}
                        type="text"
                        value={item.text}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const nextItemId = crypto.randomUUID();
                            pendingFocusBlockIdRef.current = nextItemId;
                            applyDraftChange(
                              (prev) => ({
                                ...prev,
                                blocks: prev.blocks.map((b) => {
                                  if (b.id !== block.id || b.kind !== 'CHECKLIST') {
                                    return b;
                                  }
                                  const nextItems = [...b.items];
                                  nextItems.splice(idx + 1, 0, {
                                    id: nextItemId,
                                    text: '',
                                    isChecked: false,
                                    indentLevel: item.indentLevel,
                                  });
                                  return { ...b, items: nextItems };
                                }),
                              }),
                              'immediate'
                            );
                          }
                        }}
                        onChange={(e) =>
                          applyDraftChange(
                            (prev) => ({
                              ...prev,
                              blocks: prev.blocks.map((b) =>
                                b.id === block.id && b.kind === 'CHECKLIST'
                                  ? {
                                      ...b,
                                      items: b.items.map((c, i) =>
                                        i === idx ? { ...c, text: e.target.value } : c
                                      ),
                                    }
                                  : b
                              ),
                            }),
                            'coalesce'
                          )
                        }
                        placeholder="Checklist item..."
                        className={`flex-1 bg-transparent py-1 text-sm focus:outline-none ${
                          item.isChecked ? 'line-through opacity-55' : ''
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          applyDraftChange(
                            (prev) => ({
                              ...prev,
                              blocks: prev.blocks.map((b) =>
                                b.id === block.id && b.kind === 'CHECKLIST'
                                  ? {
                                      ...b,
                                      items: b.items.map((c, i) =>
                                        i === idx
                                          ? {
                                              ...c,
                                              indentLevel: Math.max(0, c.indentLevel - 1),
                                            }
                                          : c
                                      ),
                                    }
                                  : b
                              ),
                            }),
                            'immediate'
                          )
                        }
                        className="rounded p-1 opacity-60 hover:opacity-100"
                        title="Outdent"
                      >
                        <Outdent className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applyDraftChange(
                            (prev) => ({
                              ...prev,
                              blocks: prev.blocks.map((b) =>
                                b.id === block.id && b.kind === 'CHECKLIST'
                                  ? {
                                      ...b,
                                      items: b.items.map((c, i) =>
                                        i === idx
                                          ? {
                                              ...c,
                                              indentLevel: Math.min(3, c.indentLevel + 1),
                                            }
                                          : c
                                      ),
                                    }
                                  : b
                              ),
                            }),
                            'immediate'
                          )
                        }
                        className="rounded p-1 opacity-60 hover:opacity-100"
                        title="Indent"
                      >
                        <Indent className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applyDraftChange((prev) => {
                            const updated = prev.blocks
                              .map((b) =>
                                b.id === block.id && b.kind === 'CHECKLIST'
                                  ? {
                                      ...b,
                                      items: b.items.filter((_, i) => i !== idx),
                                    }
                                  : b
                              )
                              .filter(
                                (b) => b.kind !== 'CHECKLIST' || b.items.length > 0
                              );
                            return { ...prev, blocks: normalizeBlocks(updated) };
                          }, 'immediate')
                        }
                        className="rounded p-1 opacity-60 hover:opacity-100 text-red-600"
                        title="Remove item"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              );
            }

            if (block.kind === 'TABLE') {
              const tbl = block.table;
              return (
                <div
                  key={block.id}
                  className="rounded-2xl border border-black/10 dark:border-white/15 bg-white/70 dark:bg-black/20 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#673AB7] dark:text-[#D1C4E9] tabular-nums">
                      Table ({tbl.rows} × {tbl.cols})
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => addTableRow(block.id)}
                        className="rounded-lg border border-black/10 dark:border-white/15 px-2.5 py-1 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10"
                      >
                        + Row
                      </button>
                      <button
                        type="button"
                        onClick={() => addTableCol(block.id)}
                        className="rounded-lg border border-black/10 dark:border-white/15 px-2.5 py-1 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10"
                      >
                        + Column
                      </button>
                      {tbl.rows > 1 && (
                        <button
                          type="button"
                          onClick={() => removeTableRow(block.id)}
                          className="rounded-lg border border-black/10 dark:border-white/15 px-2 py-1 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10"
                          title="Remove last row"
                        >
                          - Row
                        </button>
                      )}
                      {tbl.cols > 1 && (
                        <button
                          type="button"
                          onClick={() => removeTableCol(block.id)}
                          className="rounded-lg border border-black/10 dark:border-white/15 px-2 py-1 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10"
                          title="Remove last column"
                        >
                          - Col
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => removeBlock(block.id)}
                        className="rounded-lg p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                        title="Remove table"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-sm">
                      <tbody>
                        {tbl.cells.map((row, ri) => (
                          <tr key={ri}>
                            {row.map((cell, ci) => (
                              <td
                                key={ci}
                                className="border border-black/15 dark:border-white/15 p-0"
                              >
                                <input
                                  type="text"
                                  value={cell}
                                  onChange={(e) =>
                                    updateTableCell(block.id, ri, ci, e.target.value)
                                  }
                                  placeholder={`R${ri + 1}C${ci + 1}`}
                                  className="w-full min-w-[100px] bg-transparent px-2.5 py-2 focus:bg-white/50 dark:focus:bg-white/5 focus:outline-none"
                                />
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            }

            if (block.kind === 'CODE') {
              return (
                <div
                  key={block.id}
                  className="rounded-2xl border border-black/10 dark:border-white/15 bg-black/5 dark:bg-black/30 p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Code2 className="h-4 w-4 text-[#673AB7] dark:text-[#D1C4E9] shrink-0" />
                      <input
                        type="text"
                        value={block.language}
                        onChange={(e) =>
                          applyDraftChange(
                            (prev) => ({
                              ...prev,
                              blocks: prev.blocks.map((b) =>
                                b.id === block.id && b.kind === 'CODE'
                                  ? { ...b, language: e.target.value }
                                  : b
                              ),
                            }),
                            'coalesce'
                          )
                        }
                        placeholder="Language (js, py, sql...)"
                        className="w-36 rounded-lg border border-black/10 dark:border-white/15 bg-white/70 dark:bg-[#18132B] px-2.5 py-1 text-xs font-mono focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(block.code);
                          emitToast('Code copied');
                        }}
                        className="flex items-center gap-1 rounded-lg border border-black/10 dark:border-white/15 px-2.5 py-1 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => removeBlock(block.id)}
                        className="rounded-lg p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                        title="Remove code block"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <textarea
                    ref={(el) => {
                      if (el && pendingFocusBlockIdRef.current === block.id) {
                        pendingFocusBlockIdRef.current = null;
                        requestAnimationFrame(() => el.focus());
                      }
                    }}
                    rows={5}
                    value={block.code}
                    onChange={(e) =>
                      applyDraftChange(
                        (prev) => ({
                          ...prev,
                          blocks: prev.blocks.map((b) =>
                            b.id === block.id && b.kind === 'CODE'
                              ? { ...b, code: e.target.value }
                              : b
                          ),
                        }),
                        'coalesce'
                      )
                    }
                    placeholder="// Paste or write code..."
                    spellCheck={false}
                    style={{ fontFamily: "'JetBrains Mono', ui-monospace, monospace" }}
                    className="w-full resize-y rounded-xl border border-black/10 dark:border-white/10 bg-white/80 dark:bg-[#141024] p-3 text-sm leading-relaxed focus:outline-none"
                  />
                </div>
              );
            }

            // block.kind === 'LINK'
            const linkItem = block.link;
            const safeLinkHref = sanitizeExternalLinkUrl(linkItem.url);
            return (
              <div
                key={block.id}
                className="rounded-2xl border border-black/10 dark:border-white/15 bg-white/70 dark:bg-black/20 p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#673AB7] dark:text-[#D1C4E9]">
                    <Link2 className="h-3.5 w-3.5" />
                    <span>Link</span>
                  </div>
                  <div className="flex items-center gap-3">
                    {safeLinkHref && (
                      <a
                        href={safeLinkHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1 text-xs font-semibold text-[#673AB7] dark:text-[#D1C4E9] hover:underline"
                      >
                        <span>Open Link</span>
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => removeBlock(block.id)}
                      className="rounded p-1 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                      title="Remove link"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="url"
                    value={linkItem.url}
                    onChange={(e) =>
                      applyDraftChange(
                        (prev) => ({
                          ...prev,
                          blocks: prev.blocks.map((b) =>
                            b.id === block.id && b.kind === 'LINK'
                              ? { ...b, link: { ...b.link, url: e.target.value } }
                              : b
                          ),
                        }),
                        'coalesce'
                      )
                    }
                    placeholder="https://example.com"
                    className="rounded-xl border border-black/10 dark:border-white/15 bg-white/80 dark:bg-[#18132B] px-3 py-2 text-sm focus:outline-none"
                  />
                  <input
                    type="text"
                    value={linkItem.category}
                    onChange={(e) =>
                      applyDraftChange(
                        (prev) => ({
                          ...prev,
                          blocks: prev.blocks.map((b) =>
                            b.id === block.id && b.kind === 'LINK'
                              ? { ...b, link: { ...b.link, category: e.target.value } }
                              : b
                          ),
                        }),
                        'coalesce'
                      )
                    }
                    placeholder="Category (Article, Tool, Reference)"
                    className="rounded-xl border border-black/10 dark:border-white/15 bg-white/80 dark:bg-[#18132B] px-3 py-2 text-sm focus:outline-none"
                  />
                  <input
                    type="text"
                    value={linkItem.title}
                    onChange={(e) =>
                      applyDraftChange(
                        (prev) => ({
                          ...prev,
                          blocks: prev.blocks.map((b) =>
                            b.id === block.id && b.kind === 'LINK'
                              ? { ...b, link: { ...b.link, title: e.target.value } }
                              : b
                          ),
                        }),
                        'coalesce'
                      )
                    }
                    placeholder="Link Title"
                    className="rounded-xl border border-black/10 dark:border-white/15 bg-white/80 dark:bg-[#18132B] px-3 py-2 text-sm focus:outline-none"
                  />
                  <input
                    type="text"
                    value={linkItem.description}
                    onChange={(e) =>
                      applyDraftChange(
                        (prev) => ({
                          ...prev,
                          blocks: prev.blocks.map((b) =>
                            b.id === block.id && b.kind === 'LINK'
                              ? { ...b, link: { ...b.link, description: e.target.value } }
                              : b
                          ),
                        }),
                        'coalesce'
                      )
                    }
                    placeholder="Short description"
                    className="rounded-xl border border-black/10 dark:border-white/15 bg-white/80 dark:bg-[#18132B] px-3 py-2 text-sm focus:outline-none"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom Rich Formatting Toolbar */}
      <RichFormattingToolbar
        editorMode={editorMode}
        currentFont={noteFont}
        currentFontSizeSp={noteFontSize}
        activeFormats={activeFormats}
        onFormatAction={handleFormatAction}
        onFontChange={(newFont) => {
          applyDraftChange((prev) => ({ ...prev, noteFont: newFont }), 'immediate');
          emitToast(`Font: ${newFont}`);
        }}
        onFontSizeChange={(newSize) =>
          applyDraftChange((prev) => ({ ...prev, noteFontSize: newSize }), 'coalesce')
        }
        onAddPhoto={() => photoInputRef.current?.click()}
        onAddSketch={handleAddSketch}
        onAddPdf={() => pdfInputRef.current?.click()}
        onAddAudio={() => audioInputRef.current?.click()}
        onAddTable={handleAddTable}
        onAddChecklist={handleAddChecklist}
        onAddCodeBlock={handleAddCodeBlock}
        onAddLink={handleAddLink}
      />

      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => handleFilesSelected(e, 'photo(s)', 'image/png')}
        className="hidden"
      />

      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        onChange={(e) => handleFilesSelected(e, 'PDF(s)', 'application/pdf')}
        className="hidden"
      />

      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*"
        multiple
        onChange={(e) => handleFilesSelected(e, 'audio file(s)', 'audio/mpeg')}
        className="hidden"
      />

      {showMovePrivateAuth && (
        <PrivateSafeAuthDialog
          isSetPasscodeMode={!settings.privateSafePasscode}
          onConfirm={async (code) => {
            if (!settings.privateSafePasscode) {
              if (isLanClient) {
                emitToast('PrivateSafe passcode must be set on the host device');
                return false;
              }
              const setOk = await setPrivateSafePasscode(code);
              if (setOk) {
                setShowMovePrivateAuth(false);
                applyDraftChange((prev) => ({ ...prev, isPrivate: true }), 'immediate');
                emitToast('Moved to PrivateSafe');
              }
              return setOk;
            }
            const ok = await unlockPrivateSafeAndWait(code);
            if (ok) {
              setShowMovePrivateAuth(false);
              applyDraftChange((prev) => ({ ...prev, isPrivate: true }), 'immediate');
              emitToast('Moved to PrivateSafe');
            }
            return ok;
          }}
          onDismiss={() => setShowMovePrivateAuth(false)}
        />
      )}
    </div>
  );
}
