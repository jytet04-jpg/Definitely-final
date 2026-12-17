import React, { useState } from 'react';
import {
  CheckSquare,
  Clock,
  Code2,
  FileAudio,
  FileText,
  Image as ImageIcon,
  Link2,
  List,
  ListOrdered,
  Minus,
  Paintbrush,
  Plus,
  Quote,
  Table,
  Type,
  X,
} from 'lucide-react';
import { EditorMode } from '../types/models';
import { AVAILABLE_FONTS, getCssFontFamily } from '../constants/theme';

export type RichFormatCommand =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'bulletList'
  | 'numberedList'
  | 'h1'
  | 'h2'
  | 'quote'
  | 'timestamp'
  | 'hr';

export interface ActiveFormatsState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  bulletList: boolean;
  numberedList: boolean;
  h1: boolean;
  h2: boolean;
  quote: boolean;
}

export const EMPTY_ACTIVE_FORMATS: ActiveFormatsState = {
  bold: false,
  italic: false,
  underline: false,
  bulletList: false,
  numberedList: false,
  h1: false,
  h2: false,
  quote: false,
};

interface RichFormattingToolbarProps {
  editorMode: EditorMode;
  currentFont: string;
  currentFontSizeSp: number;
  activeFormats: ActiveFormatsState;
  onFormatAction: (command: RichFormatCommand) => void;
  onFontChange: (font: string) => void;
  onFontSizeChange: (size: number) => void;
  onAddPhoto: () => void;
  onAddSketch: () => void;
  onAddPdf: () => void;
  onAddAudio: () => void;
  onAddTable: () => void;
  onAddChecklist: () => void;
  onAddCodeBlock: () => void;
  onAddLink: () => void;
}

export function RichFormattingToolbar({
  editorMode,
  currentFont,
  currentFontSizeSp,
  activeFormats,
  onFormatAction,
  onFontChange,
  onFontSizeChange,
  onAddPhoto,
  onAddSketch,
  onAddPdf,
  onAddAudio,
  onAddTable,
  onAddChecklist,
  onAddCodeBlock,
  onAddLink,
}: RichFormattingToolbarProps) {
  const [showFontModal, setShowFontModal] = useState(false);
  const [showInsertMenu, setShowInsertMenu] = useState(false);

  const insertItems = [
    { label: 'Photo', icon: ImageIcon, action: onAddPhoto },
    { label: 'Sketch', icon: Paintbrush, action: onAddSketch },
    { label: 'PDF', icon: FileText, action: onAddPdf },
    { label: 'Audio', icon: FileAudio, action: onAddAudio },
    { label: 'Table', icon: Table, action: onAddTable },
    { label: 'Checklist', icon: CheckSquare, action: onAddChecklist },
    { label: 'Code', icon: Code2, action: onAddCodeBlock },
    { label: 'Link', icon: Link2, action: onAddLink },
  ];

  const preserveFocus = (e: React.MouseEvent) => {
    e.preventDefault();
  };

  const activeBtnClass =
    'bg-[#673AB7] text-white dark:bg-[#7C4DFF] dark:text-white shadow-xs';
  const inactiveBtnClass =
    'hover:bg-black/5 dark:hover:bg-white/10 text-[#1C1833] dark:text-[#F0EBF9]';

  return (
    <>
      <div className="relative">
        {showInsertMenu && (
          <>
            <div
              className="fixed inset-0 z-30"
              onClick={() => setShowInsertMenu(false)}
              aria-hidden="true"
            />
            <div className="absolute bottom-full left-3 mb-2 z-40 w-64 rounded-2xl border border-[#E0D7F4] dark:border-[#362F4A] bg-white dark:bg-[#1E1835] p-2 shadow-2xl grid grid-cols-2 gap-1.5 text-[#1C1833] dark:text-[#F0EBF9]">
              {insertItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.label}
                    type="button"
                    onMouseDown={preserveFocus}
                    onClick={() => {
                      setShowInsertMenu(false);
                      item.action();
                    }}
                    className="flex items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-semibold hover:bg-[#F3EEF9] dark:hover:bg-[#282046] text-left transition-colors"
                  >
                    <Icon className="h-4 w-4 text-[#673AB7] dark:text-[#B388FF] shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}

        <div className="flex items-center gap-1 overflow-x-auto border-t border-[#E0D7F4] dark:border-[#362F4A] bg-[#F3EEF9] dark:bg-[#18132B] px-3 py-2 text-[#1C1833] dark:text-[#F0EBF9]">
          <button
            type="button"
            onMouseDown={preserveFocus}
            onClick={() => setShowInsertMenu((v) => !v)}
            className="flex items-center gap-1 rounded-lg bg-[#673AB7]/10 dark:bg-[#B388FF]/15 px-2.5 py-1.5 text-xs font-semibold text-[#673AB7] dark:text-[#D1C4E9] hover:bg-[#673AB7]/20 dark:hover:bg-[#B388FF]/25 shrink-0"
            title="Insert block into note"
          >
            <Plus className="h-4 w-4" />
            <span>Add</span>
          </button>

          <div className="mx-1 h-5 w-px bg-[#E0D7F4] dark:bg-[#362F4A] shrink-0" />

          <button
            type="button"
            onMouseDown={preserveFocus}
            onClick={() => onFormatAction('bold')}
            aria-pressed={activeFormats.bold}
            className={`rounded-lg px-2.5 py-1.5 text-sm font-bold transition-colors shrink-0 ${
              activeFormats.bold ? activeBtnClass : inactiveBtnClass
            }`}
            title="Bold"
          >
            B
          </button>
          <button
            type="button"
            onMouseDown={preserveFocus}
            onClick={() => onFormatAction('italic')}
            aria-pressed={activeFormats.italic}
            className={`rounded-lg px-2.5 py-1.5 text-sm italic font-semibold transition-colors shrink-0 ${
              activeFormats.italic ? activeBtnClass : inactiveBtnClass
            }`}
            title="Italic"
          >
            I
          </button>
          <button
            type="button"
            onMouseDown={preserveFocus}
            onClick={() => onFormatAction('underline')}
            aria-pressed={activeFormats.underline}
            className={`rounded-lg px-2.5 py-1.5 text-sm underline font-semibold transition-colors shrink-0 ${
              activeFormats.underline ? activeBtnClass : inactiveBtnClass
            }`}
            title="Underline"
          >
            U
          </button>

          <button
            type="button"
            onMouseDown={preserveFocus}
            onClick={() => onFormatAction('bulletList')}
            aria-pressed={activeFormats.bulletList}
            className={`rounded-lg p-1.5 transition-colors shrink-0 ${
              activeFormats.bulletList ? activeBtnClass : inactiveBtnClass
            }`}
            title="Bullet List"
          >
            <List className="h-4 w-4" />
          </button>
          <button
            type="button"
            onMouseDown={preserveFocus}
            onClick={() => onFormatAction('numberedList')}
            aria-pressed={activeFormats.numberedList}
            className={`rounded-lg p-1.5 transition-colors shrink-0 ${
              activeFormats.numberedList ? activeBtnClass : inactiveBtnClass
            }`}
            title="Numbered List"
          >
            <ListOrdered className="h-4 w-4" />
          </button>
          <button
            type="button"
            onMouseDown={preserveFocus}
            onClick={onAddChecklist}
            className={`rounded-lg p-1.5 transition-colors shrink-0 ${inactiveBtnClass}`}
            title="Insert Checklist"
          >
            <CheckSquare className="h-4 w-4" />
          </button>

          <button
            type="button"
            onMouseDown={preserveFocus}
            onClick={() => setShowFontModal(true)}
            className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
            title="Font Settings"
          >
            <Type className="h-4 w-4" />
            <span className="hidden sm:inline">{currentFont}</span>
          </button>

          {editorMode === 'ADVANCED' && (
            <>
              <div className="mx-1 h-5 w-px bg-[#E0D7F4] dark:bg-[#362F4A] shrink-0" />
              <button
                type="button"
                onMouseDown={preserveFocus}
                onClick={() => onFormatAction('h1')}
                aria-pressed={activeFormats.h1}
                className={`rounded-lg px-2 py-1.5 text-xs font-bold transition-colors shrink-0 ${
                  activeFormats.h1 ? activeBtnClass : inactiveBtnClass
                }`}
                title="Heading 1"
              >
                H1
              </button>
              <button
                type="button"
                onMouseDown={preserveFocus}
                onClick={() => onFormatAction('h2')}
                aria-pressed={activeFormats.h2}
                className={`rounded-lg px-2 py-1.5 text-xs font-bold transition-colors shrink-0 ${
                  activeFormats.h2 ? activeBtnClass : inactiveBtnClass
                }`}
                title="Heading 2"
              >
                H2
              </button>
              <button
                type="button"
                onMouseDown={preserveFocus}
                onClick={() => onFormatAction('quote')}
                aria-pressed={activeFormats.quote}
                className={`rounded-lg p-1.5 transition-colors shrink-0 ${
                  activeFormats.quote ? activeBtnClass : inactiveBtnClass
                }`}
                title="Quote Block"
              >
                <Quote className="h-4 w-4" />
              </button>
              <button
                type="button"
                onMouseDown={preserveFocus}
                onClick={onAddCodeBlock}
                className={`rounded-lg p-1.5 transition-colors shrink-0 ${inactiveBtnClass}`}
                title="Insert Code Block"
              >
                <Code2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onMouseDown={preserveFocus}
                onClick={onAddTable}
                className={`rounded-lg p-1.5 transition-colors shrink-0 ${inactiveBtnClass}`}
                title="Insert Table"
              >
                <Table className="h-4 w-4" />
              </button>
              <button
                type="button"
                onMouseDown={preserveFocus}
                onClick={() => onFormatAction('timestamp')}
                className={`rounded-lg p-1.5 transition-colors shrink-0 ${inactiveBtnClass}`}
                title="Insert Date & Time"
              >
                <Clock className="h-4 w-4" />
              </button>
              <button
                type="button"
                onMouseDown={preserveFocus}
                onClick={() => onFormatAction('hr')}
                className={`rounded-lg p-1.5 transition-colors shrink-0 ${inactiveBtnClass}`}
                title="Horizontal Divider"
              >
                <Minus className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </div>

      {showFontModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setShowFontModal(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-[#E0D7F4] dark:border-[#362F4A] bg-white dark:bg-[#18132B] p-6 shadow-xl text-[#1C1833] dark:text-[#F0EBF9]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h4 className="font-display text-lg font-bold">Editor Font Settings</h4>
              <button
                type="button"
                onClick={() => setShowFontModal(false)}
                className="rounded-lg p-1 hover:bg-black/5 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <div className="text-xs font-semibold text-[#4A4458] dark:text-[#C8C0DD] mb-2">
                  Font Family
                </div>
                <div className="space-y-1 max-h-56 overflow-y-auto">
                  {AVAILABLE_FONTS.map((font) => (
                    <label
                      key={font}
                      className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 hover:bg-[#F3EEF9] dark:hover:bg-[#1E1835] cursor-pointer text-sm"
                    >
                      <input
                        type="radio"
                        name="editor-font"
                        checked={currentFont.toLowerCase() === font.toLowerCase()}
                        onChange={() => onFontChange(font)}
                        className="accent-[#673AB7]"
                      />
                      <span style={{ fontFamily: getCssFontFamily(font) }}>{font}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between text-xs font-semibold text-[#4A4458] dark:text-[#C8C0DD] mb-1">
                  <span>Font Size</span>
                  <span className="tabular-nums font-mono">{Math.round(currentFontSizeSp)} sp</span>
                </div>
                <input
                  type="range"
                  min={12}
                  max={28}
                  step={1}
                  value={currentFontSizeSp}
                  onChange={(e) => onFontSizeChange(Number(e.target.value))}
                  className="w-full accent-[#673AB7]"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setShowFontModal(false)}
                className="rounded-xl bg-[#673AB7] hover:bg-[#5E35B1] px-4 py-2 text-sm font-semibold text-white"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
