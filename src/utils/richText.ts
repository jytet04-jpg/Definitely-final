const ALLOWED_TAGS = new Set([
  'B',
  'STRONG',
  'I',
  'EM',
  'U',
  'S',
  'STRIKE',
  'DEL',
  'UL',
  'OL',
  'LI',
  'H1',
  'H2',
  'H3',
  'BLOCKQUOTE',
  'HR',
  'P',
  'DIV',
  'BR',
  'SPAN',
  'CODE',
  'PRE',
]);

function escapeHtmlText(str: string): string {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function plainTextToRichHtml(text: string): string {
  if (!text) return '';
  const lines = text.split(/\r?\n/);
  return lines
    .map((line) => (line.length === 0 ? '<div><br></div>' : `<div>${escapeHtmlText(line)}</div>`))
    .join('');
}

function sanitizeSafeInlineStyle(rawStyle: string): string {
  if (!rawStyle) return '';
  const safeProps: string[] = [];
  const decls = rawStyle.split(';');
  for (const decl of decls) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim().toLowerCase();
    if (!val || /url\(|expression|javascript:/i.test(val)) continue;
    if (prop === 'font-weight' && /^(bold|bolder|[5-9]00)$/.test(val)) {
      safeProps.push(`font-weight:${val}`);
    } else if (prop === 'font-style' && /^(italic|oblique)$/.test(val)) {
      safeProps.push(`font-style:${val}`);
    } else if (prop === 'text-decoration' || prop === 'text-decoration-line') {
      if (/underline/.test(val)) {
        safeProps.push('text-decoration:underline');
      } else if (/line-through/.test(val)) {
        safeProps.push('text-decoration:line-through');
      }
    }
  }
  return safeProps.join(';');
}

export function sanitizeRichTextHtml(rawHtml: string): string {
  if (!rawHtml || !rawHtml.trim()) return '';
  if (typeof DOMParser === 'undefined') {
    return escapeHtmlText(rawHtml);
  }
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html');
    const sourceRoot = doc.body.firstElementChild;
    if (!sourceRoot) return '';

    const cleanDoc = document.implementation.createHTMLDocument('');
    const sanitizeNode = (node: Node): Node | null => {
      if (node.nodeType === Node.TEXT_NODE) {
        return cleanDoc.createTextNode(node.textContent || '');
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        return null;
      }
      const el = node as HTMLElement;
      const tag = el.tagName.toUpperCase();

      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED') {
        return null;
      }

      if (!ALLOWED_TAGS.has(tag)) {
        const frag = cleanDoc.createDocumentFragment();
        for (const child of Array.from(el.childNodes)) {
          const cleaned = sanitizeNode(child);
          if (cleaned) frag.appendChild(cleaned);
        }
        return frag;
      }

      const outTag = tag === 'H3' ? 'h2' : tag.toLowerCase();
      const outEl = cleanDoc.createElement(outTag);
      if (outTag === 'span' || outTag === 'p' || outTag === 'div') {
        const safeStyle = sanitizeSafeInlineStyle(el.getAttribute('style') || '');
        if (safeStyle) {
          outEl.setAttribute('style', safeStyle);
        }
      }
      for (const child of Array.from(el.childNodes)) {
        const cleaned = sanitizeNode(child);
        if (cleaned) outEl.appendChild(cleaned);
      }
      return outEl;
    };

    const container = cleanDoc.createElement('div');
    for (const child of Array.from(sourceRoot.childNodes)) {
      const cleaned = sanitizeNode(child);
      if (cleaned) container.appendChild(cleaned);
    }

    const html = container.innerHTML.trim();
    if (!html || html === '<br>' || html === '<div><br></div>' || html === '<p><br></p>') {
      return '';
    }
    return html;
  } catch {
    return escapeHtmlText(rawHtml);
  }
}

export function hasRichHtmlContent(html?: string | null): boolean {
  if (!html || !html.trim()) return false;
  if (/<hr\b|<li\b/i.test(html)) return true;
  return richHtmlToPlainText(html).trim().length > 0;
}

export function richHtmlToPlainText(rawHtml: string): string {
  if (!rawHtml || !rawHtml.trim()) return '';
  if (typeof DOMParser === 'undefined') {
    return rawHtml.replace(/<[^>]+>/g, '').trim();
  }
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html');
    const root = doc.body.firstElementChild;
    if (!root) return '';

    const chunks: string[] = [];
    const walk = (node: Node, listCtx?: { ordered: boolean; index: number }) => {
      if (node.nodeType === Node.TEXT_NODE) {
        chunks.push(node.textContent || '');
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as HTMLElement;
      const tag = el.tagName.toUpperCase();
      if (tag === 'BR') {
        chunks.push('\n');
        return;
      }
      if (tag === 'HR') {
        if (chunks.length > 0 && !chunks[chunks.length - 1].endsWith('\n')) {
          chunks.push('\n');
        }
        chunks.push('────────\n');
        return;
      }
      if (tag === 'UL') {
        if (chunks.length > 0 && !chunks[chunks.length - 1].endsWith('\n')) {
          chunks.push('\n');
        }
        for (const child of Array.from(el.children)) {
          walk(child, { ordered: false, index: 0 });
        }
        return;
      }
      if (tag === 'OL') {
        if (chunks.length > 0 && !chunks[chunks.length - 1].endsWith('\n')) {
          chunks.push('\n');
        }
        let idx = 1;
        for (const child of Array.from(el.children)) {
          walk(child, { ordered: true, index: idx++ });
        }
        return;
      }
      if (tag === 'LI') {
        if (chunks.length > 0 && !chunks[chunks.length - 1].endsWith('\n')) {
          chunks.push('\n');
        }
        const prefix = listCtx?.ordered ? `${listCtx.index}. ` : '• ';
        chunks.push(prefix);
        for (const child of Array.from(el.childNodes)) {
          walk(child);
        }
        if (chunks.length > 0 && !chunks[chunks.length - 1].endsWith('\n')) {
          chunks.push('\n');
        }
        return;
      }

      const isBlock =
        tag === 'P' ||
        tag === 'DIV' ||
        tag === 'H1' ||
        tag === 'H2' ||
        tag === 'H3' ||
        tag === 'BLOCKQUOTE' ||
        tag === 'PRE';

      if (isBlock && chunks.length > 0 && !chunks[chunks.length - 1].endsWith('\n')) {
        chunks.push('\n');
      }

      for (const child of Array.from(el.childNodes)) {
        walk(child);
      }

      if (isBlock && chunks.length > 0 && !chunks[chunks.length - 1].endsWith('\n')) {
        chunks.push('\n');
      }
    };

    for (const child of Array.from(root.childNodes)) {
      walk(child);
    }

    return chunks
      .join('')
      .replace(/\u00a0/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/\n+$/, '');
  } catch {
    return rawHtml.replace(/<[^>]+>/g, '').trim();
  }
}

export function richHtmlToMarkdown(rawHtml: string): string {
  if (!rawHtml || !rawHtml.trim()) return '';
  if (typeof DOMParser === 'undefined') {
    return richHtmlToPlainText(rawHtml);
  }
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html');
    const root = doc.body.firstElementChild;
    if (!root) return '';

    const convertChildren = (parent: Node, listCtx?: { ordered: boolean; index: number }): string => {
      let out = '';
      for (const child of Array.from(parent.childNodes)) {
        out += convertNode(child, listCtx);
      }
      return out;
    };

    const convertNode = (node: Node, listCtx?: { ordered: boolean; index: number }): string => {
      if (node.nodeType === Node.TEXT_NODE) {
        return (node.textContent || '').replace(/\u00a0/g, ' ');
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const el = node as HTMLElement;
      const tag = el.tagName.toUpperCase();

      if (tag === 'BR') return '\n';
      if (tag === 'HR') return '\n---\n\n';
      if (tag === 'B' || tag === 'STRONG') {
        const inner = convertChildren(el).trim();
        return inner ? `**${inner}**` : '';
      }
      if (tag === 'I' || tag === 'EM') {
        const inner = convertChildren(el).trim();
        return inner ? `*${inner}*` : '';
      }
      if (tag === 'U') {
        const inner = convertChildren(el).trim();
        return inner ? `<u>${inner}</u>` : '';
      }
      if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') {
        const inner = convertChildren(el).trim();
        return inner ? `~~${inner}~~` : '';
      }
      if (tag === 'CODE') {
        return `\`${convertChildren(el)}\``;
      }
      if (tag === 'SPAN') {
        const inner = convertChildren(el);
        const st = (el.getAttribute('style') || '').toLowerCase();
        let res = inner;
        if (st.includes('font-weight:bold') || /font-weight:\s*[6-9]00/.test(st)) {
          res = res.trim() ? `**${res.trim()}**` : res;
        }
        if (st.includes('font-style:italic')) {
          res = res.trim() ? `*${res.trim()}*` : res;
        }
        if (st.includes('underline')) {
          res = res.trim() ? `<u>${res.trim()}</u>` : res;
        }
        return res;
      }
      if (tag === 'H1') {
        return `# ${convertChildren(el).trim()}\n\n`;
      }
      if (tag === 'H2' || tag === 'H3') {
        return `## ${convertChildren(el).trim()}\n\n`;
      }
      if (tag === 'BLOCKQUOTE') {
        const lines = convertChildren(el).trim().split('\n');
        return lines.map((l) => `> ${l}`).join('\n') + '\n\n';
      }
      if (tag === 'UL') {
        const items = Array.from(el.children)
          .map((c) => convertNode(c, { ordered: false, index: 0 }))
          .join('');
        return `\n${items}\n`;
      }
      if (tag === 'OL') {
        let idx = 1;
        const items = Array.from(el.children)
          .map((c) => convertNode(c, { ordered: true, index: idx++ }))
          .join('');
        return `\n${items}\n`;
      }
      if (tag === 'LI') {
        const prefix = listCtx?.ordered ? `${listCtx.index}. ` : '- ';
        return `${prefix}${convertChildren(el).trim()}\n`;
      }
      if (tag === 'P' || tag === 'DIV') {
        const inner = convertChildren(el).replace(/\n+$/, '');
        return inner ? `${inner}\n` : '\n';
      }
      return convertChildren(el);
    };

    return convertChildren(root).replace(/\n{3,}/g, '\n\n').trim();
  } catch {
    return richHtmlToPlainText(rawHtml);
  }
}

export function joinRichHtml(aHtml: string, bHtml: string): string {
  const cleanA = sanitizeRichTextHtml(aHtml);
  const cleanB = sanitizeRichTextHtml(bHtml);
  if (!cleanA) return cleanB;
  if (!cleanB) return cleanA;
  return `${cleanA}<div><br></div>${cleanB}`;
}
