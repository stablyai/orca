import {
  InputRule,
  markInputRule,
  markPasteRule,
  PasteRule,
  type AnyExtension,
  type MarkConfig
} from '@tiptap/core'
import { Bold } from '@tiptap/extension-bold'
import { Italic } from '@tiptap/extension-italic'
import { Strike } from '@tiptap/extension-strike'
import type { MarkType, ResolvedPos } from '@tiptap/pm/model'
import StarterKit, { type StarterKitOptions } from '@tiptap/starter-kit'

type EmphasisDelimiter = '**' | '__' | '*' | '_' | '~~'

/** Markdown only reads a delimiter as emphasis when text touches both inner sides; Tiptap's doesn't. */
function emphasisShortcutPatterns(delimiter: EmphasisDelimiter): {
  input: RegExp
  paste: RegExp
} {
  const mark = delimiter.replace(/[*_~]/g, '\\$&')
  const char = `\\${delimiter[0]}`
  // Same groups as Tiptap's patterns: the delimited run, then the text that keeps the mark.
  const source = `(?:^|\\s)(${mark}(?!\\s)([^${char}]+)(?<!\\s)${mark})`
  return { input: new RegExp(`${source}$`), paste: new RegExp(source, 'g') }
}

const CJK = String.raw`[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\uFF01-\uFF60“”‘’…—]`
const WORD_CHAR = String.raw`[^\s\p{P}\p{S}]`
// Bounded, so that a long paste without spaces stays linear.
const NOT_IN_URL = String.raw`(?<!(?::\/\/|www\.)\S{0,500})`
// Every marked run edits the document three times; hundreds in one paste would freeze the editor.
const MAX_PASTE_STEPS = 300
const MAX_PASTED_BLOCK_LENGTH = 5_000

function hasLiteralDelimiterBefore($pos: ResolvedPos, delimiter: string): boolean {
  return $pos.parent
    .cut(0, $pos.parentOffset)
    .children.some(
      ({ text, marks }) => text?.includes(delimiter) && !marks.some(({ type }) => type.spec.code)
    )
}

/** CJK has no space before emphasis. Beside punctuation, Markdown may read the delimiter as text. */
function emphasisAfterCjkRules(
  delimiter: '**' | '~~',
  type: MarkType
): { input: InputRule; paste: PasteRule } {
  const literal = delimiter.replace(/\*/g, '\\*')
  const mark = `${literal}${NOT_IN_URL}`
  const text = `${WORD_CHAR}(?:[^\`${delimiter[0]}]*${WORD_CHAR})?`
  const source = `(?<=${CJK})(${mark}(${text})${mark})`
  // Code spans and other pairs match without a group, so the paste rule steps over them.
  const otherPair = `${literal}[^\`${delimiter[0]}]*${literal}`
  const pasted = new RegExp(`\`+[^\`]*\`+|${source}|${otherPair}`, 'gu')

  const input = markInputRule({ find: new RegExp(`${source}(?<!\`.*)$`, 'u'), type })
  const paste = markPasteRule({
    find: (block) =>
      block.length > MAX_PASTED_BLOCK_LENGTH
        ? []
        : Array.from(block.matchAll(pasted), (match) => ({
            index: match.index,
            text: match[0],
            replaceWith: match[2]
          })).filter(({ replaceWith }) => replaceWith),
    type
  })
  return {
    input: new InputRule({
      find: input.find,
      // An earlier delimiter that stayed text may own this one, which would mark the words between.
      handler: (props) =>
        hasLiteralDelimiterBefore(props.state.doc.resolve(props.range.from), delimiter)
          ? null
          : input.handler(props)
    }),
    paste: new PasteRule({
      find: paste.find,
      // Null leaves the whole paste as text.
      handler: (props) =>
        props.state.tr.steps.length >= MAX_PASTE_STEPS ? null : paste.handler(props)
    })
  }
}

function emphasisShortcutRules(
  delimiters: EmphasisDelimiter[]
): Pick<MarkConfig, 'addInputRules' | 'addPasteRules'> {
  const patterns = delimiters.map(emphasisShortcutPatterns)
  const afterCjk = delimiters.filter((delimiter) => delimiter === '**' || delimiter === '~~')
  return {
    addInputRules() {
      return [
        ...patterns.map(({ input }) => markInputRule({ find: input, type: this.type })),
        ...afterCjk.map((delimiter) => emphasisAfterCjkRules(delimiter, this.type).input)
      ]
    },
    addPasteRules() {
      return [
        ...patterns.map(({ paste }) => markPasteRule({ find: paste, type: this.type })),
        ...afterCjk.map((delimiter) => emphasisAfterCjkRules(delimiter, this.type).paste)
      ]
    }
  }
}

/** Registered ahead of StarterKit so the replaced marks keep the kit's schema order. */
export function starterKitWithEmphasisShortcuts(
  options: Partial<StarterKitOptions>
): AnyExtension[] {
  return [
    Bold.extend(emphasisShortcutRules(['**', '__'])),
    Italic.extend(emphasisShortcutRules(['*', '_'])),
    Strike.extend(emphasisShortcutRules(['~~'])),
    StarterKit.configure({ ...options, bold: false, italic: false, strike: false })
  ]
}
