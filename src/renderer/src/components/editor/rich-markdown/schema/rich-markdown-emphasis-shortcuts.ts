import {
  commands as coreCommands,
  InputRule,
  markInputRule,
  markPasteRule,
  PasteRule,
  type Range,
  type AnyExtension,
  type MarkConfig,
  type RawCommands
} from '@tiptap/core'
import { Bold } from '@tiptap/extension-bold'
import { Italic } from '@tiptap/extension-italic'
import { Strike } from '@tiptap/extension-strike'
import type { MarkType, Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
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

const EMPHASIS_MARKS = new Set(['bold', 'italic', 'strike'])
const ENDS_WITH_WORD_CHAR = new RegExp(`${WORD_CHAR}$`, 'u')
const STARTS_WITH_WORD_CHAR = new RegExp(`^${WORD_CHAR}`, 'u')

function removeEmphasisBetweenCodeAndWord(tr: Transaction, from: number, to: number): void {
  const isCode = (node: ProseMirrorNode): boolean => node.marks.some(({ type }) => type.spec.code)
  const { doc } = tr
  doc.nodesBetween(
    Math.max(0, from - 1),
    Math.min(doc.content.size, to + 1),
    (node, pos, parent, index) => {
      if (!node.isText || !isCode(node)) {
        return
      }
      const before = index > 0 ? parent?.child(index - 1) : null
      const after = parent?.maybeChild(index + 1)
      const words = [
        before && !isCode(before) && ENDS_WITH_WORD_CHAR.test(before.text ?? '') ? before : null,
        after && !isCode(after) && STARTS_WITH_WORD_CHAR.test(after.text ?? '') ? after : null
      ]
      for (const mark of node.marks) {
        if (
          EMPHASIS_MARKS.has(mark.type.name) &&
          words.some((word) => word && !mark.isInSet(word.marks))
        ) {
          tr.removeMark(pos, pos + node.nodeSize, mark)
        }
      }
    }
  )
}

/** Markdown reads `**` between a code span and a letter as text, so no toggle may end emphasis there. */
export const toggleMarkAroundCode: RawCommands['toggleMark'] =
  (type, attributes, options) => (props) => {
    const { tr, dispatch, commands } = props
    const { doc, selection } = tr
    const toggled = coreCommands.toggleMark(type, attributes, options)(props)
    if (!dispatch || selection.empty) {
      return toggled
    }
    removeEmphasisBetweenCodeAndWord(tr, selection.from, selection.to)
    // The rest of the selection already had the mark, so this press turns it off.
    return tr.doc.eq(doc) ? commands.unsetMark(type, options) : toggled
  }

/** Text typed after emphasized code must not go on as code. */
function emphasisInputRule(find: RegExp, type: MarkType): InputRule {
  const rule = markInputRule({ find, type })
  return new InputRule({
    find,
    handler: (props) => {
      const handled = rule.handler(props)
      props.state.tr.removeStoredMark(props.state.schema.marks.code)
      return handled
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
