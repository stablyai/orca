import type { PhrasingContent } from 'mdast'
import type MarkdownIt from 'markdown-it'
import {
  findProseUrlEnd,
  splitAtProseUrlTerminators
} from '../../../../../src/shared/text/prose-url-boundary'

type Linkify = MarkdownIt['linkify']
type Link = NonNullable<ReturnType<Linkify['matchAtStart']>>

function trimWebLink(link: Link): Link | null {
  const { raw } = link
  if (!/^(?:https?:\/\/|www\.)/i.test(raw)) {
    return link
  }
  let end = raw.length
  while (end && '?!.,:*_~'.includes(raw[end - 1])) {
    // Long punctuation runs would leave thousands of emphasis tokens for markdown-it to parse.
    if (raw.length - end === 64) {
      return link
    }
    end--
  }
  // Keep dunder names whole even when an earlier underscore could close emphasis here.
  if (
    raw.startsWith('__', end) &&
    /\W__[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*$/u.test(raw.slice(0, end))
  ) {
    end += 2
  }
  const removed = raw.length - end
  if (!removed) {
    return link
  }
  if (end <= link.schema.length + 2) {
    return null
  }
  return {
    ...link,
    lastIndex: link.lastIndex - removed,
    raw: raw.slice(0, end),
    text: link.text.slice(0, -removed),
    url: link.url.slice(0, -removed)
  }
}

// Once Markdown has paired emphasis, leftover underscores belong to the URL.
export function keepUrlUnderscores(previous: PhrasingContent | undefined, text: string): string {
  const link =
    previous?.type === 'emphasis' || previous?.type === 'strong'
      ? previous.children.at(-1)
      : previous
  if (text[0] !== '_' || link?.type !== 'link' || !/^https?:\/\//i.test(link.url)) {
    return text
  }
  const label = link.children[0]
  if (label?.type !== 'text') {
    return text
  }
  const suffix = /^_+/.exec(text)![0]
  link.url += suffix
  label.value += suffix
  return text.slice(suffix.length)
}

// Split at prose punctuation before linkify; otherwise non-ASCII suffixes like ）。 remain in URL path.
export function boundLinkifyUrls(linkify: Linkify): void {
  const match = linkify.match.bind(linkify)
  const matchAtStart = linkify.matchAtStart.bind(linkify)

  linkify.match = (text) => {
    const links: NonNullable<ReturnType<Linkify['match']>> = []
    let offset = 0
    splitAtProseUrlTerminators(text).forEach((piece, index) => {
      if (index % 2 === 0) {
        for (const candidate of match(piece) ?? []) {
          // Leave README.md and setup.py alone. Only www. links can omit the scheme.
          if (!candidate.schema && !/^www\./i.test(candidate.raw)) {
            continue
          }
          const link = trimWebLink(candidate)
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
    return link && trimWebLink(link)
  }
}
