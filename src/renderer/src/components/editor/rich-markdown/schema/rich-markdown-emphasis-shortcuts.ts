import { markInputRule, markPasteRule, type AnyExtension, type MarkConfig } from '@tiptap/core'
import { Bold } from '@tiptap/extension-bold'
import { Italic } from '@tiptap/extension-italic'
import { Strike } from '@tiptap/extension-strike'
import StarterKit, { type StarterKitOptions } from '@tiptap/starter-kit'
import { correctMarkInputRule, TypedLinkOpeners } from './rich-markdown-mark-input-rule'

type EmphasisDelimiter = '**' | '__' | '*' | '_' | '~~'

/** Markdown only reads a delimiter as emphasis when text touches both inner sides; Tiptap's doesn't. */
export function emphasisShortcutPatterns(delimiter: EmphasisDelimiter): {
  input: RegExp
  paste: RegExp
} {
  const mark = delimiter === '~~' ? '~~(?!~)' : delimiter.replace(/[*_~]/g, '\\$&')
  const char = `\\${delimiter[0]}`
  // A single tilde is not a strike delimiter, so a tilde in an email can sit inside one.
  const inner = delimiter === '~~' ? '(?:[^~]|~(?!~))+' : `[^${char}]+`
  // Same groups as Tiptap's patterns: the delimited run, then the text that keeps the mark.
  const source = `(?:^|\\s)(${mark}(?!\\s)(${inner})(?<!\\s)${mark})`
  return { input: new RegExp(`${source}$`), paste: new RegExp(source, 'g') }
}

function emphasisShortcutRules(
  delimiters: EmphasisDelimiter[]
): Pick<MarkConfig, 'addInputRules' | 'addPasteRules'> {
  return {
    addInputRules() {
      return delimiters.map((delimiter) =>
        correctMarkInputRule(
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
    TypedLinkOpeners,
    Bold.extend(emphasisShortcutRules(['**', '__'])),
    Italic.extend(emphasisShortcutRules(['*', '_'])),
    Strike.extend(emphasisShortcutRules(['~~'])),
    StarterKit.configure({ ...options, bold: false, italic: false, strike: false })
  ]
}
