import { Decoration } from '@tiptap/pm/view'
import { translate } from '@/i18n/i18n'
import { getCodeBlockLanguageLabel } from '@/components/editor/rich-markdown/code-blocks/rich-markdown-code-block-languages'
import type { CodeBlock, MarkdownSyntax } from './native-chat-composer-markdown-syntax'
import type { PromptTextIndex } from './native-chat-composer-text-index'
import type { ComposerCodeHighlights } from './native-chat-composer-code-highlights'

const MARK_CLASS = {
  strong: 'nc-md-strong',
  emphasis: 'nc-md-em',
  strike: 'nc-md-strike',
  code: 'nc-md-code',
  link: 'nc-md-link'
} as const
// Fence languages people type short; the picker lists full names.
const LANGUAGE_ALIASES = new Map(
  Object.entries({
    js: 'javascript',
    ts: 'typescript',
    py: 'python',
    rb: 'ruby',
    rs: 'rust',
    sh: 'shell',
    zsh: 'shell',
    yml: 'yaml',
    md: 'markdown'
  })
)

type Range = { from: number; to: number }

// Every line is its own paragraph, and ProseMirror places line decorations in time that grows
// with lines times decorations; past this a block stays plain text.
const MAX_FRAMED_CODE_LINES = 200

/** The document range of a text range, or null when an end falls inside a pill's text: a pill is
 *  one atom, so a range ending inside it would cover, hide or style the whole pill. */
function documentRange(index: PromptTextIndex, from: number, to: number): Range | null {
  const start = index.position(from)
  const end = index.position(to)
  return to > from && index.offset(start) === from && index.offset(end) === to
    ? { from: start, to: end }
    : null
}

/** Everything drawn for the text in `range` with the caret away: styles, hidden markers, bullets,
 *  checkboxes, rules, code frames, coloring and language buttons. Ranges cover whole chunks, so a
 *  change rebuilds only the chunks it touched. */
export function chunkDecorations(
  index: PromptTextIndex,
  syntax: MarkdownSyntax,
  highlights: ComposerCodeHighlights,
  range: Range,
  lineStyles: boolean
): Decoration[] {
  const decorations: Decoration[] = []
  const within = (item: Range): boolean => item.from >= range.from && item.to <= range.to
  const firstLine = index.line(range.from)
  const lastLine = index.line(range.to)
  const inline = (from: number, to: number, attrs: Record<string, string>): void => {
    const target = documentRange(index, from, to)
    if (target) {
      decorations.push(Decoration.inline(target.from, target.to, attrs))
    }
  }
  const line = (number: number, className: string): void => {
    if (lineStyles) {
      const { from, to } = index.paragraph(number)
      decorations.push(Decoration.node(from, to, { class: className }))
    }
  }
  for (const mark of syntax.marks.filter(within)) {
    const isCode = mark.mark === 'code'
    inline(mark.from + mark.open, mark.to - mark.close, { class: MARK_CLASS[mark.mark] })
    inline(mark.from, mark.from + mark.open, {
      class: isCode ? 'nc-md-code nc-md-code-open' : 'nc-md-hidden'
    })
    inline(mark.to - mark.close, mark.to, {
      class: isCode ? 'nc-md-code nc-md-code-close' : 'nc-md-hidden'
    })
  }
  for (const { line: number, style, marker } of syntax.lines) {
    if (number < firstLine || number > lastLine) {
      continue
    }
    line(number, `nc-md-${style}`)
    if (marker) {
      const end = index.text.indexOf('\n', marker.to)
      const rest = index.text.slice(marker.to, end === -1 ? undefined : end)
      // A line that is only its marker keeps its height, so the caret can still reach it.
      inline(marker.from, marker.to, { class: rest.trim() ? 'nc-md-hidden' : 'nc-md-blank' })
    }
  }
  for (const bullet of syntax.bullets.filter(within)) {
    inline(bullet.from, bullet.to, { class: 'nc-md-bullet' })
  }
  for (const task of syntax.tasks.filter(within)) {
    inline(task.from, task.to, {
      class: task.checked ? 'nc-md-task nc-md-task-checked' : 'nc-md-task'
    })
  }
  syntax.code.forEach((block, ordinal) => {
    if (
      framedCodeLines(index, block) !== null &&
      block.info.from >= range.from &&
      block.info.from <= range.to
    ) {
      decorations.push(...codeDecorations(index, block, ordinal, highlights, lineStyles))
    }
  })
  // ProseMirror checks added line frames in one forward pass and drops any that come out of order.
  return decorations.sort((a, b) => a.from - b.from || a.to - b.to)
}

/** How many lines a code block's frame spans, or null when it is too long to style. */
export function framedCodeLines(_index: PromptTextIndex, block: CodeBlock): number | null {
  const lines = block.close - block.open + 1
  return lines <= MAX_FRAMED_CODE_LINES ? lines : null
}

function codeDecorations(
  index: PromptTextIndex,
  block: CodeBlock,
  ordinal: number,
  highlights: ComposerCodeHighlights,
  lineStyles: boolean
): Decoration[] {
  const decorations: Decoration[] = []
  const last = block.close
  for (let number = block.open; lineStyles && number <= last; number++) {
    const fence = number === block.open || number === block.close ? ' nc-md-code-fence' : ''
    const first = number === block.open ? ' nc-md-code-first' : ''
    const end = number === last ? ' nc-md-code-last' : ''
    const { from, to } = index.paragraph(number)
    decorations.push(Decoration.node(from, to, { class: `nc-md-code-line${fence}${first}${end}` }))
  }
  // The button is placed in its fence line's frame, so without frames it stays out.
  if (lineStyles) {
    decorations.push(
      Decoration.widget(index.paragraph(block.open).to - 1, () => languageButton(block), {
        side: 1,
        ignoreSelection: true,
        key: `language:${block.language}`
      })
    )
  }
  const language = LANGUAGE_ALIASES.get(block.language) ?? block.language
  const code = index.text.slice(block.body.from, block.body.to)
  for (const syntaxLine of highlights.progress(ordinal, language, code)?.lines ?? []) {
    let at = block.body.from + syntaxLine.start
    for (const token of syntaxLine.tokens) {
      if (token.color && token.content.trim()) {
        decorations.push(
          Decoration.inline(index.position(at), index.position(at + token.content.length), {
            style: `color:${token.color}`
          })
        )
      }
      at += token.content.length
    }
  }
  return decorations
}

function languageButton(block: CodeBlock): HTMLElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.contentEditable = 'false'
  button.className =
    'nc-md-language absolute end-2 top-0 z-10 h-6 max-w-[min(60%,12rem)] truncate rounded-md border border-border bg-popover ps-2 pe-6 text-2xs font-medium text-popover-foreground shadow-xs select-none hover:bg-accent hover:text-accent-foreground'
  // Mouse only: from the keyboard, the fence's info string is the language, edited in place.
  button.tabIndex = -1
  button.dataset.ncMdLanguage = block.language
  button.textContent = block.language
    ? getCodeBlockLanguageLabel(LANGUAGE_ALIASES.get(block.language) ?? block.language)
    : translate('components.native-chat.composer.codeLanguagePlain', 'Plain text')
  button.setAttribute(
    'aria-label',
    translate('components.native-chat.composer.codeLanguagePick', 'Code block language')
  )
  return button
}

/** The few markers the caret brings back: the runs it touches and the marked lines it is on. They
 *  sit over the hidden ones from `chunkDecorations`, so a caret move redraws only these. */
export function revealDecorations(
  index: PromptTextIndex,
  syntax: MarkdownSyntax,
  caret: Range
): Decoration[] {
  const decorations: Decoration[] = []
  const touches = (item: Range): boolean => caret.from <= item.to && caret.to >= item.from
  const fromLine = index.line(caret.from)
  const toLine = index.line(caret.to)
  const reveal = (from: number, to: number): void => {
    const target = documentRange(index, from, to)
    if (target) {
      decorations.push(Decoration.inline(target.from, target.to, { class: 'nc-md-revealed' }))
    }
  }
  const revealLine = (number: number): void => {
    const { from, to } = index.paragraph(number)
    decorations.push(Decoration.node(from, to, { class: 'nc-md-revealed' }))
  }
  for (const mark of syntax.marks) {
    if (touches(mark)) {
      reveal(mark.from, mark.from + mark.open)
      reveal(mark.to - mark.close, mark.to)
    }
  }
  for (const line of syntax.lines) {
    if (line.line >= fromLine && line.line <= toLine) {
      revealLine(line.line)
      if (line.marker) {
        reveal(line.marker.from, line.marker.to)
      }
    }
  }
  for (const item of [...syntax.bullets, ...syntax.tasks]) {
    if (touches({ from: item.from, to: item.to + 1 })) {
      reveal(item.from, item.to)
    }
  }
  return decorations
}
