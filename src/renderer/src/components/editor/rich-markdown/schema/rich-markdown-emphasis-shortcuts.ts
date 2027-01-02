import {
  InputRule,
  markInputRule,
  markPasteRule,
  PasteRule,
  type Range,
  type AnyExtension,
  type MarkConfig
} from '@tiptap/core'
import { Bold } from '@tiptap/extension-bold'
import { Italic } from '@tiptap/extension-italic'
import { Strike } from '@tiptap/extension-strike'
import type { MarkType, Node, ResolvedPos } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'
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

const CJK = String.raw`[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\uFF01-\uFF60\u201C\u201D\u2018\u2019\u2026\u2014]`
const WORD_CHAR = String.raw`[^\s\p{P}\p{S}]`
const STARTS_WITH_WORD_CHAR = new RegExp(`^${WORD_CHAR}`, 'u')
const ENDS_WITH_WORD_CHAR = new RegExp(`${WORD_CHAR}$`, 'u')
// Bounded, so that a long paste without spaces stays linear.
const NOT_IN_URL = String.raw`(?<!(?::\/\/|www\.)\S{0,500})`
// Every marked run edits the document three times; many in one paste would freeze a long note.
const MAX_PASTE_STEPS = 90
const MAX_PASTED_BLOCK_LENGTH = 5_000

function hasLiteralDelimiterBefore($pos: ResolvedPos, delimiter: string): boolean {
  return $pos.parent
    .cut(0, $pos.parentOffset)
    .children.some(
      ({ text, marks }) => text?.includes(delimiter) && !marks.some(({ type }) => type.spec.code)
    )
}

// Elsewhere a backtick is an apostrophe (don`t) or a key (Ctrl+`).
const ENDS_IN_OPEN_CODE = /(?:^|[\s\ufffc\p{Lo}\p{Ps}"'])`(?![\s`"'\p{Pe},.;:!?])[^`\ufffc]*$/u

/** The next backtick would turn the text up to `pos` into code, where a delimiter is just text. */
function isInOpenCode(doc: Node, pos: number): boolean {
  const { parent, parentOffset } = doc.resolve(pos)
  return (
    parent.children.some(({ text }) => text?.includes('`')) &&
    ENDS_IN_OPEN_CODE.test(parent.textBetween(0, parentOffset, undefined, '\ufffc'))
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
  // Code spans match without a group, so the paste rule steps over them.
  const pasted = new RegExp(`\`+[^\`]*\`+|${source}`, 'gu')

  const input = markInputRule({ find: new RegExp(`${source}$(?<!\`.*)`, 'u'), type })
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
  // A delimiter in code is text, and an earlier one that stayed text may own this one.
  const mayMarkWrongWords = ({ state, range }: { state: EditorState; range: Range }): boolean =>
    hasLiteralDelimiterBefore(state.doc.resolve(range.from), delimiter) ||
    isInOpenCode(state.doc, range.from) ||
    state.doc.rangeHasMark(range.from, range.to, state.schema.marks.code)
  return {
    input: new InputRule({
      find: input.find,
      handler: (props) => (mayMarkWrongWords(props) ? null : input.handler(props))
    }),
    paste: new PasteRule({
      find: paste.find,
      handler: (props) => {
        if (props.state.tr.steps.length >= MAX_PASTE_STEPS) {
          // Null leaves the whole paste as text.
          return null
        }
        return mayMarkWrongWords(props) ? undefined : paste.handler(props)
      }
    })
  }
}

/** Markers around code are text when a letter touches them, and the next one is not typed yet. */
function emphasisInputRule(find: RegExp, type: MarkType): InputRule {
  const rule = markInputRule({ find, type })
  return new InputRule({
    find,
    handler: (props) => {
      const { state, range, match } = props
      const from = range.from + match[0].search(/\S/)
      return state.doc.rangeHasMark(from, range.to, state.schema.marks.code) ||
        // A backtick just before the closing delimiter names the key, as in **Ctrl + `**.
        (!match[2].endsWith('`') && isInOpenCode(state.doc, range.to))
        ? null
        : rule.handler(props)
    }
  })
}

function emphasisPasteRule(find: RegExp, type: MarkType): PasteRule {
  const rule = markPasteRule({ find, type })
  return new PasteRule({
    find,
    handler: (props) => {
      const { state, range, match } = props
      const { code } = state.schema.marks
      const opening = range.from + match[0].search(/\S/)
      const delimiterLength = match[1].indexOf(match[2])
      // A delimiter inside code is part of the code.
      if (
        state.doc.rangeHasMark(opening, opening + delimiterLength, code) ||
        state.doc.rangeHasMark(range.to - delimiterLength, range.to, code) ||
        isInOpenCode(state.doc, range.from)
      ) {
        return undefined
      }
      const before = state.doc.resolve(range.from).nodeBefore?.text ?? ''
      const after = state.doc.resolve(range.to).nodeAfter?.text ?? ''
      const staysText =
        after.startsWith(match[1][0]) ||
        STARTS_WITH_WORD_CHAR.test(after) ||
        (/^\S/.test(match[0]) && ENDS_WITH_WORD_CHAR.test(before))
      return staysText && state.doc.rangeHasMark(range.from, range.to, code)
        ? undefined
        : rule.handler(props)
    }
  })
}

function emphasisShortcutRules(
  delimiters: EmphasisDelimiter[]
): Pick<MarkConfig, 'addInputRules' | 'addPasteRules'> {
  const patterns = delimiters.map(emphasisShortcutPatterns)
  const afterCjk = delimiters.filter((delimiter) => delimiter === '**' || delimiter === '~~')
  return {
    addInputRules() {
      return [
        ...patterns.map(({ input }) => emphasisInputRule(input, this.type)),
        ...afterCjk.map((delimiter) => emphasisAfterCjkRules(delimiter, this.type).input)
      ]
    },
    addPasteRules() {
      return [
        ...patterns.map(({ paste }) => emphasisPasteRule(paste, this.type)),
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
