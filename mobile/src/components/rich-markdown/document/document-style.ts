import { paletteForScheme, type, type MobileColorScheme } from '../../../theme/mobile-theme'
import { CSS_CODE_FONT_STACK } from '../../../theme/css-code-font-stack'
import { TEXT_INPUT_FONT_SIZE } from '../../../platform/text-input/text-input-font-size'

// Read theme at build time; native embeds sheet, page scopes it to editor host.
// #editor scrolls itself: iOS WebKit stops drawing selection ~2 screens into an editable scrolled by a separate box (#34472).
// Bind size to text-input seam: native body size, web>=16px floor prevents iOS focus zoom that keyboard seam mistakes for no keyboard; one binding keeps both hosts aligned.
// The chat's type ramp, so a note reads like a reply: body chatBody, headings on the chat heading roles.
const px = (value: number) => `${value}px`
const heading = (role: { fontSize: number; lineHeight: number; letterSpacing?: number }) =>
  `font-size: ${px(role.fontSize)}; line-height: ${px(role.lineHeight)}; letter-spacing: ${px(role.letterSpacing ?? 0)};`

export function richMarkdownEditorStyle(scheme: MobileColorScheme): string {
  const colors = paletteForScheme(scheme)
  return `    :root {
      color-scheme: ${scheme};
      --background: ${colors.chatCanvas};
      --editor-surface: ${colors.chatCanvas};
      --foreground: ${colors.textPrimary};
      --muted-foreground: ${colors.textSecondary};
      --muted: ${colors.bgRaised};
      --border: ${colors.borderSubtle};
      --primary: ${colors.textPrimary};
      --primary-foreground: ${colors.bgBase};
      --accent-link: ${colors.accentBlue};
      --font-mono: ${CSS_CODE_FONT_STACK};
      --font-sans: -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", sans-serif;
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      width: 100%;
      min-height: 100%;
      margin: 0;
      background: var(--editor-surface);
      color: var(--foreground);
      font-family: var(--font-sans);
    }
    #editor {
      height: 100%;
      overflow: auto;
      overscroll-behavior: contain;
      padding: 18px 16px 0;
      outline: none;
      font-size: ${TEXT_INPUT_FONT_SIZE}px;
      line-height: ${px(type.chatBody.lineHeight)};
      word-wrap: break-word;
      overflow-wrap: anywhere;
      caret-color: var(--foreground);
    }
    #editor[contenteditable="false"] {
      opacity: 0.78;
    }
    #editor:empty::before,
    #editor p.is-empty:first-child::before {
      content: attr(data-placeholder);
      color: var(--muted-foreground);
      pointer-events: none;
    }
    #editor > :first-child { margin-top: 0; }
    /* Blocks keep only a bottom margin, so collapsing gives 16 above a heading, 6 under it and 12
       between other blocks; list items sit 6 apart. */
    h1, h2, h3, h4, h5, h6 {
      margin: 16px 0 6px;
      font-weight: 600;
      ${heading(type.chatHeading3)}
    }
    h1 { ${heading(type.chatHeading1)} }
    h2 { ${heading(type.detailTitle)} }
    p, ul, ol, blockquote { margin: 0 0 12px; }
    /* Room under the last line; as padding it holds the box taller than what a keyboard leaves of a phone on its side. */
    #editor > :last-child { margin-bottom: 124px; }
    ul, ol { padding-left: 1.5em; }
    ul { list-style: disc; }
    ol { list-style: decimal; }
    li { margin: 0; }
    li + li { margin-top: 6px; }
    li > p, ul[data-type="taskList"] > li > div > p { margin: 0; }
    ul[data-type="taskList"] {
      padding-left: 0;
      list-style: none;
    }
    /* Keep Chromium's native list editing and leave the checkbox outside the caret's line. */
    ul[data-type="taskList"] > li {
      position: relative;
      min-height: ${px(type.chatBody.lineHeight)};
      padding-left: 22px;
    }
    ul[data-type="taskList"] > li > label {
      position: absolute;
      left: 0;
      display: flex;
      align-items: center;
      height: ${px(type.chatBody.lineHeight)};
      user-select: none;
    }
    ul[data-type="taskList"] input[type="checkbox"] {
      appearance: none;
      width: 16px;
      height: 16px;
      margin: 0;
      border: 1.5px solid color-mix(in srgb, var(--foreground) 55%, transparent);
      border-radius: 4px;
      background: transparent;
      position: relative;
    }
    ul[data-type="taskList"] input[type="checkbox"]:checked {
      background: var(--primary);
      border-color: var(--primary);
    }
    ul[data-type="taskList"] input[type="checkbox"]:checked::after {
      content: "";
      position: absolute;
      left: 4px;
      top: 1px;
      width: 5px;
      height: 9px;
      border: solid var(--primary-foreground);
      border-width: 0 2px 2px 0;
      transform: rotate(45deg);
    }
    ul[data-type="taskList"] input[type="checkbox"]:disabled {
      opacity: 0.65;
    }
    ul[data-type="taskList"] > li > div {
      display: flow-root;
    }
    ul[data-type="taskList"] > li[data-checked="true"] > label ~ :is(div, p) {
      text-decoration: line-through;
      color: var(--muted-foreground);
    }
    blockquote {
      padding: 0.5em 1em;
      border-left: 3px solid var(--border);
      border-radius: 0 6px 6px 0;
      color: var(--muted-foreground);
      background: color-mix(in srgb, var(--foreground) 2%, transparent);
    }
    /* Block table scrolls sideways instead of squeezing columns to fit the phone (#36412). */
    table {
      display: block;
      overflow-x: auto;
      margin: 1em 0;
      border-collapse: collapse;
      font-size: 0.95em;
    }
    /* break-word and keep-all size columns to whole words, CJK runs too (#editor's anywhere wraps letters); max-width caps unbreakable runs like URLs; 1% cells still stretch a narrow table to full width. */
    th, td {
      width: 1%;
      max-width: 16em;
      padding: 8px 14px;
      border: 1px solid var(--border);
      text-align: left;
      vertical-align: top;
      overflow-wrap: break-word;
      word-break: keep-all;
    }
    th {
      font-weight: 600;
      background: color-mix(in srgb, var(--foreground) 4%, transparent);
    }
    tr:nth-child(odd) td {
      background: color-mix(in srgb, var(--foreground) 1.5%, transparent);
    }
    code {
      padding: 0.2em 0.4em;
      border-radius: 5px;
      background: color-mix(in srgb, var(--foreground) 8%, transparent);
      font-size: ${px(type.code.fontSize)};
      font-family: var(--font-mono);
    }
    pre {
      margin: 0 0 12px;
      padding: 14px 18px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--foreground) 6%, transparent);
      overflow-x: auto;
      line-height: ${px(type.code.lineHeight)};
      background: color-mix(in srgb, var(--foreground) 6%, transparent);
      font-family: var(--font-mono);
      white-space: pre-wrap;
    }
    pre::before {
      content: attr(data-language);
      display: block;
      min-height: 13px;
      margin-bottom: 4px;
      color: var(--muted-foreground);
      font-size: 11px;
      text-transform: uppercase;
    }
    pre code {
      padding: 0;
      border-radius: 0;
      background: transparent;
      font-size: ${px(type.code.fontSize)};
      white-space: pre-wrap;
    }
    hr {
      margin: 1.5em 0;
      border: none;
      border-top: 1px solid var(--border);
    }
    a {
      color: var(--accent-link);
      text-decoration: underline;
      text-decoration-color: color-mix(in srgb, currentColor 40%, transparent);
      text-underline-offset: 2px;
    }
    img {
      display: block;
      max-width: 100%;
      margin: 0.75em 0;
      border-radius: 8px;
    }`
}
