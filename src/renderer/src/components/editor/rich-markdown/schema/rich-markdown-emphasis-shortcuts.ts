import {
  markInputRule,
  markPasteRule,
  type AnyExtension,
  type InputRule,
  type MarkConfig
} from '@tiptap/core'
import { Bold } from '@tiptap/extension-bold'
import { Italic } from '@tiptap/extension-italic'
import { Strike } from '@tiptap/extension-strike'
import type { MarkType } from '@tiptap/pm/model'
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

/** Tiptap takes the next character's marks from the marked text, so a link in it would spread. */
export function keepTypingMarks(rule: InputRule, type: MarkType): InputRule {
  const { handler } = rule
  rule.handler = (props) => {
    const { match, range } = props
    const { doc, storedMarks, selection, tr } = props.state
    const label = match.at(-1)!
    const labelEnd = match[0].indexOf(label) + label.length
    // Text inserted in one go is not in the document yet, and Tiptap would delete what follows instead.
    if (
      range.from + labelEnd > doc.content.size ||
      doc.textBetween(range.from, range.from + labelEnd) !== match[0].slice(0, labelEnd)
    ) {
      return null
    }
    const marks = storedMarks ?? selection.$from.marks()
    const result = handler(props)
    if (result !== null) {
      tr.setStoredMarks(type.removeFromSet(marks))
    }
    return result
  }
  return rule
}

function emphasisShortcutRules(
  delimiters: EmphasisDelimiter[]
): Pick<MarkConfig, 'addInputRules' | 'addPasteRules'> {
  return {
    addInputRules() {
      return delimiters.map((delimiter) =>
        keepTypingMarks(
          markInputRule({ find: emphasisShortcutPatterns(delimiter).input, type: this.type }),
          this.type
        )
      )
    },
    addPasteRules() {
      return delimiters.map((delimiter) =>
        markPasteRule({ find: emphasisShortcutPatterns(delimiter).paste, type: this.type })
      )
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
