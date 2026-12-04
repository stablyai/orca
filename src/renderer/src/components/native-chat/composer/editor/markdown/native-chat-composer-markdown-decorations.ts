import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { EditorState } from '@tiptap/pm/state'
import { translate } from '@/i18n/i18n'
import { getCodeBlockLanguageLabel } from '@/components/editor/rich-markdown/code-blocks/rich-markdown-code-block-languages'
import type { MarkdownSyntax } from './native-chat-composer-markdown-syntax'
import type { PromptTextIndex } from './native-chat-composer-text-index'
import type { ComposerCodeHighlights } from './native-chat-composer-code-highlights'

const MARK_CLASS = {
  strong: 'nc-md-strong',
  emphasis: 'nc-md-em',
  strike: 'nc-md-strike',
  code: 'nc-md-code'
} as const
// Both themes ride on the token, as the transcript's code blocks color theirs.
const TOKEN_CLASS = 'text-(color:--syntax-light) dark:text-(color:--syntax-dark)'

/** What never depends on the selection: run and line styles, code coloring, language buttons. */
export function styleDecorations(
  index: PromptTextIndex,
  syntax: MarkdownSyntax,
  highlights: ComposerCodeHighlights
): Decoration[] {
  const decorations: Decoration[] = []
  const inline = (from: number, to: number, attrs: Record<string, string>): void => {
    if (to > from) {
      decorations.push(Decoration.inline(index.position(from), index.position(to), attrs))
    }
  }
  const line = (number: number, className: string): void => {
    const { from, to } = index.paragraph(number)
    decorations.push(Decoration.node(from, to, { class: className }))
  }
  for (const mark of syntax.marks) {
    inline(mark.from + mark.open, mark.to - mark.close, { class: MARK_CLASS[mark.mark] })
  }
  for (const { line: number, style } of syntax.lines) {
    line(number, `nc-md-${style}`)
  }
  const opens = new Set<number>()
  for (const block of syntax.code) {
    opens.add(block.open)
    const last = block.close ?? index.line(block.body.to)
    for (let number = block.open; number <= last; number++) {
      const fence = number === block.open || number === block.close ? ' nc-md-code-fence' : ''
      const first = number === block.open ? ' nc-md-code-first' : ''
      const end = number === last ? ' nc-md-code-last' : ''
      const edge = fence + first + end
      line(number, `nc-md-code-line${edge}`)
    }
    decorations.push(
      Decoration.widget(index.paragraph(block.open).to - 1, () => languageButton(block), {
        side: 1,
        ignoreSelection: true,
        key: `language:${block.open}:${block.language}`
      })
    )
    const code = index.text.slice(block.body.from, block.body.to)
    for (const syntaxLine of highlights.progress(block.open, block.language, code)?.lines ?? []) {
      let at = block.body.from + syntaxLine.start
      for (const token of syntaxLine.tokens) {
        if ((token.light || token.dark) && token.content.trim()) {
          inline(at, at + token.content.length, {
            class: TOKEN_CLASS,
            style: `--syntax-light:${token.light ?? 'inherit'};--syntax-dark:${token.dark ?? 'inherit'}`
          })
        }
        at += token.content.length
      }
    }
  }
  highlights.keep(opens)
  return decorations
}

function languageButton(block: MarkdownSyntax['code'][number]): HTMLElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.contentEditable = 'false'
  button.className = 'nc-md-language'
  // Mouse only: from the keyboard, the fence's info string is the language, edited in place.
  button.tabIndex = -1
  button.dataset.ncMdLanguage = block.language
  button.dataset.ncMdCodeLine = String(block.open)
  button.textContent = block.language
    ? getCodeBlockLanguageLabel(block.language)
    : translate('components.native-chat.composer.codeLanguagePlain', 'Plain text')
  button.setAttribute(
    'aria-label',
    translate('components.native-chat.composer.codeLanguagePick', 'Code block language')
  )
  return button
}

type Caret = { from: number; to: number } | null

/** Which markers the caret reveals, as one flag per marker in a fixed order: when it matches the
 *  last move's, the marker decorations stay as they are. */
export function markerVisibility(
  index: PromptTextIndex,
  syntax: MarkdownSyntax,
  caret: Caret
): string {
  const touches = (start: number, end: number): boolean =>
    caret !== null && caret.from <= end && caret.to >= start
  const onLine = (number: number | null): boolean =>
    caret !== null &&
    number !== null &&
    index.line(caret.from) <= number &&
    index.line(caret.to) >= number
  const flags = [
    ...syntax.marks.map((mark) => touches(mark.from, mark.to)),
    ...syntax.lines.map((line) => onLine(line.line)),
    ...syntax.bullets.map((bullet) => touches(bullet.from, bullet.to + 1)),
    ...syntax.tasks.map((task) => touches(task.from, task.to)),
    ...syntax.code.flatMap((block) => [onLine(block.open), onLine(block.close)])
  ]
  return flags.map((shown) => (shown ? '1' : '0')).join('')
}

/** The raw markers: muted where `visibility` shows them, hidden elsewhere. */
export function markerDecorations(
  state: EditorState,
  index: PromptTextIndex,
  syntax: MarkdownSyntax,
  visibility: string
): DecorationSet {
  let next = 0
  const shownNext = (): boolean => visibility[next++] === '1'
  const decorations: Decoration[] = []
  const inline = (start: number, end: number, attrs: Record<string, string>): void => {
    if (end > start) {
      decorations.push(Decoration.inline(index.position(start), index.position(end), attrs))
    }
  }
  const marker = (start: number, end: number, shown: boolean): void =>
    inline(start, end, { class: shown ? 'nc-md-marker' : 'nc-md-hidden' })
  for (const mark of syntax.marks) {
    const shown = shownNext()
    marker(mark.from, mark.from + mark.open, shown)
    marker(mark.to - mark.close, mark.to, shown)
  }
  for (const line of syntax.lines) {
    const shown = shownNext()
    const lineEnd = line.marker ? index.text.indexOf('\n', line.marker.to) : -1
    const rest =
      line.marker && index.text.slice(line.marker.to, lineEnd === -1 ? undefined : lineEnd)
    if (line.marker && (shown || rest?.trim())) {
      marker(line.marker.from, line.marker.to, shown)
    } else if (line.marker) {
      // A line that is only its marker keeps its height, so the caret can still reach it.
      inline(line.marker.from, line.marker.to, { class: 'nc-md-fence-hidden' })
    }
    if (line.style === 'rule' && !shown) {
      const { from: start, to: end } = index.paragraph(line.line)
      decorations.push(Decoration.node(start, end, { class: 'nc-md-rule-drawn' }))
    }
  }
  for (const bullet of syntax.bullets) {
    if (!shownNext()) {
      inline(bullet.from, bullet.to, { class: 'nc-md-bullet' })
    }
  }
  for (const task of syntax.tasks) {
    if (!shownNext()) {
      inline(task.from, task.to, {
        class: task.checked ? 'nc-md-task nc-md-task-checked' : 'nc-md-task',
        'data-nc-md-task': String(task.from)
      })
    }
  }
  for (const block of syntax.code) {
    for (const number of [block.open, block.close]) {
      if (!shownNext() && number !== null) {
        const { from: start, to: end } = index.paragraph(number)
        decorations.push(Decoration.node(start, end, { class: 'nc-md-fence-hidden' }))
      }
    }
  }
  return DecorationSet.create(state.doc, decorations)
}
