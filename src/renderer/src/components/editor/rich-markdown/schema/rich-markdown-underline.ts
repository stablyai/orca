import { createMarkdownTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import { Underline } from '@tiptap/extension-underline'

// No edge spaces or code: the serializer writes neither, and `C++ and C++` is not underlined.
const UNDERLINE = /^\+\+(?!\s)((?:\\[\s\S]|[^\\`])+?)(?<!\s)\+\+/

/** Saved files hold `++text++`. Tiptap now writes and reads only `<u>`, which here stays raw HTML. */
export const RichMarkdownUnderline = Underline.extend({
  renderMarkdown: (node, helpers) => `++${helpers.renderChildren(node)}++`,
  markdownTokenizer: {
    name: 'underline',
    level: 'inline',
    start: createMarkdownTokenizerStart('++'),
    tokenize(src, _tokens, lexer) {
      const match = UNDERLINE.exec(src)
      if (!match) {
        return undefined
      }
      const text = match[1]
      return { type: 'underline', raw: match[0], text, tokens: lexer.inlineTokens(text) }
    }
  }
})
