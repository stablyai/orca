import {
  markInputRule,
  markPasteRule,
  type AnyExtension,
  type MarkConfig,
  type PasteRuleFinder
} from '@tiptap/core'
import { Bold } from '@tiptap/extension-bold'
import { Italic } from '@tiptap/extension-italic'
import { Strike } from '@tiptap/extension-strike'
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
// Marking hundreds of runs in one huge pasted block would freeze the editor.
const MAX_PASTED_BLOCK_LENGTH = 5_000

/** CJK has no space before emphasis. Beside punctuation, Markdown may read the delimiter as text. */
function emphasisAfterCjkPatterns(delimiter: '**' | '~~'): {
  input: RegExp
  paste: PasteRuleFinder
} {
  const mark = `${delimiter.replace(/\*/g, '\\*')}${NOT_IN_URL}`
  const text = `${WORD_CHAR}(?:[^\`${delimiter[0]}]*${WORD_CHAR})?`
  const source = `(?<=${CJK})(${mark}(${text})${mark})`
  // A code span matches without a group, so the paste rule steps over it.
  const pasted = new RegExp(`\`+[^\`]*\`+|${source}`, 'gu')
  return {
    input: new RegExp(`${source}(?<!\`.*)$`, 'u'),
    paste: (block) =>
      block.length > MAX_PASTED_BLOCK_LENGTH
        ? []
        : Array.from(block.matchAll(pasted), (match) => ({
            index: match.index,
            text: match[0],
            replaceWith: match[2]
          })).filter(({ replaceWith }) => replaceWith)
  }
}

function emphasisShortcutRules(
  delimiters: EmphasisDelimiter[]
): Pick<MarkConfig, 'addInputRules' | 'addPasteRules'> {
  const patterns = delimiters.flatMap((delimiter) =>
    delimiter === '**' || delimiter === '~~'
      ? [emphasisShortcutPatterns(delimiter), emphasisAfterCjkPatterns(delimiter)]
      : [emphasisShortcutPatterns(delimiter)]
  )
  return {
    addInputRules() {
      return patterns.map(({ input }) => markInputRule({ find: input, type: this.type }))
    },
    addPasteRules() {
      return patterns.map(({ paste }) => markPasteRule({ find: paste, type: this.type }))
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
