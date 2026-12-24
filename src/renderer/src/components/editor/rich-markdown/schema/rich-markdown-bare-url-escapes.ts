import { splitAtProseUrlTerminators } from '../../../../../../shared/text/prose-url-boundary'

// The part of a bare url that Marked and GitHub both link: up to an unmatched parenthesis or trailing punctuation, and
// the underscores right after it. GitHub links `www.` only in lowercase and after a space, `*`, `_`, `~` or `(`.
const BARE_URL =
  /(?:(?<![A-Za-z\d])https?:\/\/|(?<![^\s*_~(])www\.)(?=[A-Za-z\d])(?:(?!&[lg]t;)[^\s<()]|\([^\s<()]*\))*(?:[^\s<()?!.,:;*_'"~&\\]|\([^\s<()]*\))(?:\\_)*/g
// `[[name]]` would become a document link, `$$` ends a url, and the preview reads `[a](b)` in a url as a link.
const URL_WITH_OTHER_SYNTAX = /\\\[\\\[|\\\]\(|\$\$/
// `\\` and `\*` stay: `*` could close bold or italic around the url. So does a final `[`, which could join a link after it.
const URL_ESCAPE = /\\\\|\\([_\]~]|\[(?!$))/g
// GitHub does not link a url with an underscore in its host name, so there only underscores inside a word are safe.
const UNDERSCORED_HOST = /^(?:https?:\/\/)?[^/?#]*\\_/
const WORD_UNDERSCORE = /\\\\|\\(_)(?=[\p{L}\p{N}])(?<=[\p{L}\p{N}]\\_)/gu
// A `_` or `~` that ends a url, before any punctuation, is read as text without its backslash.
const LOOSE_URL_MARK = /\\[_~](?:[^\p{L}\p{N}]{0,9}$|[^\0-\x7f\p{L}\p{N}])/u

/** Backslashes count as text inside a bare url, so an escape there breaks the link. */
export function unescapeBareUrls(markdown: string): string {
  const urls = markdown.match(/(?<!\S)\S*(?::\/\/|www\.)\S*/gi) ?? []
  // A loose mark could pair with one in another url.
  if (urls.length === 0 || (urls.length > 1 && urls.some((url) => LOOSE_URL_MARK.test(url)))) {
    return markdown
  }
  return splitAtProseUrlTerminators(markdown)
    .map((piece, index) =>
      piece.replace(BARE_URL, (url, offset: number) => {
        // The text before a later piece ends in CJK punctuation.
        const unlinkedWww = index > 0 && offset === 0 && url.startsWith('www.')
        if (unlinkedWww || URL_WITH_OTHER_SYNTAX.test(url)) {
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
