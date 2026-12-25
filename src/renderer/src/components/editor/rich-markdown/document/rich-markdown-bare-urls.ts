import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { splitAtProseUrlTerminators } from '../../../../../../shared/text/prose-url-boundary'

// A bare url up to an unmatched parenthesis or trailing punctuation, and the underscores right after it. GitHub links
// `www.` only in lowercase and after a space, `*`, `_`, `~` or `(`. After a bare `[` it is the label of a link.
const BARE_URL =
  /(?:(?<![A-Za-z\d]|(?<!\\)\[)https?:\/\/|(?<![^\s*_~(])www\.)(?=[A-Za-z\d])(?:[^\s<()]|\([^\s<()]*\))*(?:[^\s<()?!.,:;*_'"~&\\]|\([^\s<()]*\))(?:\\_)*/g
// `\\` and `\*` stay: `*` could close bold or italic around the url.
const URL_ESCAPE = /\\\\|\\([_[\]~])/g
// GitHub does not link a url with an underscore in its host name, so there only underscores inside a word are safe.
const UNDERSCORED_HOST = /^(?:https?:\/\/)?[^/?#]*\\_/
const WORD_UNDERSCORE = /\\\\|\\(_)(?=[\p{L}\p{N}])(?<=[\p{L}\p{N}]\\_)/gu

/** Backslashes count as text inside a bare url, so an escape there breaks the link. */
export function unescapeBareUrls(markdown: string): string {
  if (!/:\/\/|www\./.test(markdown)) {
    return markdown
  }
  return splitAtProseUrlTerminators(markdown)
    .map((piece, index) =>
      piece.replace(BARE_URL, (url, offset: number) => {
        // The preview reads `www.me@example.com` as an address, and the text before a later piece ends in CJK punctuation.
        const unlinkedWww =
          url.startsWith('www.') && ((index > 0 && offset === 0) || /^[^/?#]*@/.test(url))
        // The preview ends a url before `][`, and reads `[a](b)` in one as a link.
        const splitInPreview = /\\\](?:\\\[|\()/.test(piece.slice(offset, offset + url.length + 1))
        if (unlinkedWww || splitInPreview) {
          return url
        }
        return url.replace(
          UNDERSCORED_HOST.test(url) ? WORD_UNDERSCORE : URL_ESCAPE,
          (escaped, character) => character ?? escaped
        )
      })
    )
    .join('')
}

/** What a block says, apart from what an escape in a bare url adds: its backslash, and a different link around it. */
export function contentWithoutUrlEscapes(block: ProseMirrorNode): string {
  const parts = [JSON.stringify([block.type.name, block.attrs])]
  let previousMarks: string | undefined
  block.descendants((node, _pos, parent) => {
    if (!node.isText) {
      previousMarks = undefined
      parts.push(JSON.stringify([node.type.name, node.attrs]))
      return
    }
    const isCode = parent?.type.spec.code || node.marks.some((mark) => mark.type.spec.code)
    const text = isCode ? node.text! : node.text!.replaceAll('\\', '')
    const marks = JSON.stringify(
      node.marks.filter(
        ({ type, attrs }) =>
          type.name !== 'link' || (attrs.href !== node.text && attrs.href !== `http://${node.text}`)
      )
    )
    if (text && marks !== previousMarks) {
      parts.push(marks)
      previousMarks = marks
    }
    parts.push(text)
  })
  return parts.join('')
}
