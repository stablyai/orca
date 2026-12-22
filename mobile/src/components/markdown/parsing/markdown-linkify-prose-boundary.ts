import type MarkdownIt from 'markdown-it'
import {
  findProseUrlEnd,
  splitAtProseUrlTerminators
} from '../../../../../src/shared/text/prose-url-boundary'

type Linkify = MarkdownIt['linkify']
type Link = NonNullable<ReturnType<Linkify['matchAtStart']>>

/** The link without the trailing punctuation GFM leaves out; null when only a scheme is left. */
function withoutTrailingPunctuation(linkify: Linkify, link: Link): Link | null {
  let end = link.raw.length
  while ('?!.,:*_~'.includes(link.raw[end - 1])) {
    end--
  }
  // Unlike GFM, a name like `__tests__` keeps its closing underscores, or its link would break.
  if (/\W_\w*$/.test(link.raw.slice(0, end))) {
    while (link.raw[end] === '_') {
      end++
    }
  }
  const extra = link.raw.length - end
  if (extra === 0) {
    return link
  }
  const raw = link.raw.slice(0, end)
  return linkify.test(raw)
    ? {
        ...link,
        lastIndex: link.lastIndex - extra,
        raw,
        text: link.text.slice(0, -extra),
        url: link.url.slice(0, -extra)
      }
    : null
}

// Split at prose punctuation before linkify; otherwise non-ASCII suffixes like ）。 remain in URL path.
export function endLinkifyUrlsAtProsePunctuation(linkify: Linkify): void {
  const match = linkify.match.bind(linkify)
  const matchAtStart = linkify.matchAtStart.bind(linkify)

  linkify.match = (text) => {
    const links: NonNullable<ReturnType<Linkify['match']>> = []
    let offset = 0
    splitAtProseUrlTerminators(text).forEach((piece, index) => {
      if (index % 2 === 0) {
        for (const found of match(piece) ?? []) {
          const link = withoutTrailingPunctuation(linkify, found)
          if (link) {
            links.push({ ...link, index: link.index + offset, lastIndex: link.lastIndex + offset })
          }
        }
      }
      offset += piece.length
    })
    return links
  }
  linkify.matchAtStart = (text) => {
    const end = findProseUrlEnd(text)
    const link = matchAtStart(end === -1 ? text : text.slice(0, end))
    return link && withoutTrailingPunctuation(linkify, link)
  }
}
