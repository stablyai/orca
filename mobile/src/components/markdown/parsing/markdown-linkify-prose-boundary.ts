import type MarkdownIt from 'markdown-it'
import {
  findProseUrlEnd,
  splitAtProseUrlTerminators
} from '../../../../../src/shared/text/prose-url-boundary'

type Linkify = MarkdownIt['linkify']

// A scheme, email, or fuzzy host needs one of these markers. Skip linkify-it's full regex on prose.
const LINK_MARKER = /[:@]|\/\/|localhost|www\.|\.\S/i

export function configureProseLinkify(linkify: Linkify): void {
  const pretest = linkify.pretest.bind(linkify)
  const test = linkify.test.bind(linkify)
  const match = linkify.match.bind(linkify)
  const matchAtStart = linkify.matchAtStart.bind(linkify)

  linkify.pretest = (text) => LINK_MARKER.test(text) && pretest(text)
  linkify.test = (text) => LINK_MARKER.test(text) && test(text)

  // Split at prose punctuation first so non-ASCII suffixes like ）。 stay outside the URL.
  linkify.match = (text) => {
    const links: NonNullable<ReturnType<Linkify['match']>> = []
    let offset = 0
    splitAtProseUrlTerminators(text).forEach((piece, index) => {
      if (index % 2 === 0) {
        for (const link of match(piece) ?? []) {
          links.push({ ...link, index: link.index + offset, lastIndex: link.lastIndex + offset })
        }
      }
      offset += piece.length
    })
    return links
  }
  linkify.matchAtStart = (text) => {
    const end = findProseUrlEnd(text)
    return matchAtStart(end === -1 ? text : text.slice(0, end))
  }
}
