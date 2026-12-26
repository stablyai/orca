import { markInputRule, markPasteRule, type AnyExtension, type MarkConfig } from '@tiptap/core'
import { Bold } from '@tiptap/extension-bold'
import { Italic } from '@tiptap/extension-italic'
import { Strike } from '@tiptap/extension-strike'
import { Underline } from '@tiptap/extension-underline'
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

function emphasisShortcutRules(
  delimiters: EmphasisDelimiter[]
): Pick<MarkConfig, 'addInputRules' | 'addPasteRules'> {
  return {
    addInputRules() {
      return delimiters.map((delimiter) =>
        markInputRule({ find: emphasisShortcutPatterns(delimiter).input, type: this.type })
      )
    },
    addPasteRules() {
      return delimiters.map((delimiter) =>
        markPasteRule({ find: emphasisShortcutPatterns(delimiter).paste, type: this.type })
      )
    }
  }
}

const UNDERLINE_RUN = /^\+\+(?!\+?\s)((?:\\[\s\S]|\+(?!\+)|[^\\+])+)(?<!\s)(\+{2,})/
/** After a word, only its rest is an underline: `un++believ++able`, not `C++17` or `i++, j++`. */
const REST_OF_WORD = /^(?:\p{Script=Latin}|\w+$|[^!-~\p{P}](?![\s\S]*\w$))/u

function crossesCodeOrLink(text: string): boolean {
  const source = text.replace(/\\[\s\S]/g, '')
  return (
    source.split('`').length % 2 === 0 ||
    source.lastIndexOf('[') > source.lastIndexOf(']') ||
    source.lastIndexOf('](') > source.lastIndexOf(')')
  )
}

function matchUnderlinedText(src: string, precedingChar: string): string | null {
  const match = UNDERLINE_RUN.exec(src)
  if (!match) {
    return null
  }
  // Underlined text may itself end in `+`: `++A+++`.
  const text = match[1] + (/\w/.test(src.charAt(match[0].length)) ? '' : match[2].slice(2))
  const isGlued = /[\w)\]+]/.test(precedingChar)
  return (isGlued && !REST_OF_WORD.test(text)) || crossesCodeOrLink(text) ? null : text
}

/** Tiptap's tokenizer pairs any two `++`, so it underlines the text between two mentions of C++. */
const RichMarkdownUnderline = Underline.extend({
  markdownTokenizer: {
    name: 'underline',
    level: 'inline',
    start: (src) => src.indexOf('++'),
    tokenize(src, tokens, lexer) {
      if (!src.startsWith('++')) {
        return undefined
      }
      const text = matchUnderlinedText(src, tokens.at(-1)?.raw?.at(-1) ?? '')
      // Take a literal `+` here: left to Marked, each one rescans the rest of the paragraph.
      return text === null
        ? { type: 'text', raw: '+', text: '+' }
        : { type: 'underline', raw: `++${text}++`, text, tokens: lexer.inlineTokens(text) }
    }
  }
})

/** Registered ahead of StarterKit so the replaced marks keep the kit's schema order. */
export function starterKitWithEmphasisShortcuts(
  options: Partial<StarterKitOptions>
): AnyExtension[] {
  return [
    Bold.extend(emphasisShortcutRules(['**', '__'])),
    Italic.extend(emphasisShortcutRules(['*', '_'])),
    Strike.extend(emphasisShortcutRules(['~~'])),
    RichMarkdownUnderline,
    StarterKit.configure({
      ...options,
      bold: false,
      italic: false,
      strike: false,
      underline: false
    })
  ]
}
