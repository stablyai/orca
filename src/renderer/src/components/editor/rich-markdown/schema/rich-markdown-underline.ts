import { createMarkdownTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import { Underline } from '@tiptap/extension-underline'

// No edge spaces or code: the serializer writes neither, and `C++ and C++` is not underlined.
const UNDERLINE = /^\+\+(?!\s)((?:\\[\s\S]|[^\\`])+?)(?<!\s)\+\+/

/** After a word, only more of that word is an underline: `un++believ++able`, not `C++14 and C++17` or `i++, j++`. */
const REST_OF_WORD = /^(?:\p{Script=Latin}|\w+$|[^!-~\p{P}](?![\s\S]*\w$))/u

// Ending inside a link's label would break the link: `C++draft [C++17](url)`.
function endsInLinkLabel(text: string, rest: string): boolean {
  const unescaped = text.replace(/\\[\s\S]/g, '')
  return (
    unescaped.lastIndexOf('[') > unescaped.lastIndexOf(']') &&
    /^(?:\\[\s\S]|[^\\[\]])*\]\(/.test(rest)
  )
}

/** Saved files hold `++text++`. Tiptap now writes and reads only `<u>`, which here stays raw HTML. */
export const RichMarkdownUnderline = Underline.extend({
  renderMarkdown: (node, helpers) => `++${helpers.renderChildren(node)}++`,
  markdownTokenizer: {
    name: 'underline',
    level: 'inline',
    start: createMarkdownTokenizerStart('++'),
    tokenize(src, tokens, lexer) {
      const match = UNDERLINE.exec(src)
      if (!match) {
        return undefined
      }
      const text = match[1]
      const before = tokens.at(-1)?.raw?.at(-1) ?? ''
      if (
        (/[\w)\]+]/.test(before) && !REST_OF_WORD.test(text)) ||
        endsInLinkLabel(text, src.slice(match[0].length))
      ) {
        // Left to Marked, each literal `+` rescans the rest of the paragraph.
        return { type: 'text', raw: '+', text: '+' }
      }
      return { type: 'underline', raw: match[0], text, tokens: lexer.inlineTokens(text) }
    }
  }
})
