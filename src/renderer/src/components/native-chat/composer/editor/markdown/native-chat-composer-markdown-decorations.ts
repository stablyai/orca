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
      const edge =
        number === block.open
          ? ' nc-md-code-fence nc-md-code-first'
          : number === block.close
            ? ' nc-md-code-fence nc-md-code-last'
            : number === last
              ? ' nc-md-code-last'
              : ''
      line(number, `nc-md-code-line${edge}`)
    }
    decorations.push(
      Decoration.widget(index.paragraph(block.open).to - 1, () => languageButton(block), {
        side: 1,
        ignoreSelection: true,
        key: `language:${block.info.from}:${block.language}`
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
  button.dataset.ncMdLanguage = block.language
  button.dataset.from = String(block.info.from)
  button.dataset.to = String(block.info.to)
  button.textContent = block.language
    ? getCodeBlockLanguageLabel(block.language)
    : translate('components.native-chat.composer.codeLanguagePlain', 'Plain text')
  button.setAttribute(
    'aria-label',
    translate('components.native-chat.composer.codeLanguagePick', 'Code block language')
  )
  return button
}

/** The raw markers, shown muted where the selection touches them and hidden elsewhere; `caret` is
 *  null while the composer is unfocused, which hides them all. */
export function markerDecorations(
  state: EditorState,
  index: PromptTextIndex,
  syntax: MarkdownSyntax,
  caret: { from: number; to: number } | null
): DecorationSet {
  const touches = (start: number, end: number): boolean =>
    caret !== null && caret.from <= end && caret.to >= start
  const onLine = (number: number): boolean =>
    caret !== null && index.line(caret.from) <= number && index.line(caret.to) >= number
  const decorations: Decoration[] = []
  const inline = (start: number, end: number, attrs: Record<string, string>): void => {
    if (end > start) {
      decorations.push(Decoration.inline(index.position(start), index.position(end), attrs))
    }
  }
  const marker = (start: number, end: number, shown: boolean): void =>
    inline(start, end, { class: shown ? 'nc-md-marker' : 'nc-md-hidden' })
  for (const mark of syntax.marks) {
    const shown = touches(mark.from, mark.to)
    marker(mark.from, mark.from + mark.open, shown)
    marker(mark.to - mark.close, mark.to, shown)
  }
  for (const line of syntax.lines) {
    const shown = onLine(line.line)
    if (line.marker) {
      marker(line.marker.from, line.marker.to, shown)
    }
    if (line.style === 'rule' && !shown) {
      const { from: start, to: end } = index.paragraph(line.line)
      decorations.push(Decoration.node(start, end, { class: 'nc-md-rule-drawn' }))
    }
  }
  for (const bullet of syntax.bullets) {
    if (!touches(bullet.from, bullet.to + 1)) {
      inline(bullet.from, bullet.to, { class: 'nc-md-bullet' })
    }
  }
  for (const task of syntax.tasks) {
    if (!touches(task.from, task.to)) {
      inline(task.from, task.to, {
        class: task.checked ? 'nc-md-task nc-md-task-checked' : 'nc-md-task',
        'data-nc-md-task': String(task.from)
      })
    }
  }
  for (const block of syntax.code) {
    for (const number of [block.open, block.close]) {
      if (number !== null && !onLine(number)) {
        const { from: start, to: end } = index.paragraph(number)
        decorations.push(Decoration.node(start, end, { class: 'nc-md-fence-hidden' }))
      }
    }
  }
  return DecorationSet.create(state.doc, decorations)
}
