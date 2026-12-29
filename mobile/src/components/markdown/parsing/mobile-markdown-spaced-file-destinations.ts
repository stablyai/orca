import type MarkdownIt from 'markdown-it'
import {
  isSpacedFileDestination,
  spacedDestinationReader
} from '../../../../../src/shared/markdown/markdown-spaced-file-destination'

type ParseLinkDestination = MarkdownIt['helpers']['parseLinkDestination']

/** Where the spaced file path at `start` meets its `)`, or -1. */
function spacedFileEnd(src: string, start: number, max: number): number {
  const read = spacedDestinationReader()
  for (let pos = start; pos < max; pos += 1) {
    const step = read(src.charCodeAt(pos))
    if (step !== 'more') {
      return step === 'end' && isSpacedFileDestination(src.slice(start, pos)) ? pos : -1
    }
  }
  return -1
}

/** Desktop chat's spaced file paths (src/shared/markdown/remark-spaced-file-destinations.ts) for markdown-it. */
export function withSpacedFileDestinations(
  { parseLinkDestination, parseLinkTitle }: MarkdownIt['helpers'],
  unescapeAll: MarkdownIt['utils']['unescapeAll']
): ParseLinkDestination {
  /** Whether only a title, or nothing, stands between a destination and its `)`. */
  function isClosed(src: string, start: number, max: number): boolean {
    const afterSpace = (from: number): number => {
      let pos = from
      while (pos < max && /[ \t\n]/.test(src[pos]!)) {
        pos += 1
      }
      return pos
    }
    const next = afterSpace(start)
    const title = parseLinkTitle(src, next, max)
    return src[title.ok && next > start ? afterSpace(title.pos) : next] === ')'
  }
  return (src, start, max) => {
    const link = parseLinkDestination(src, start, max)
    // `(` leaves out `[label]: destination` definitions, which read through here too.
    if (src[start - 1] !== '(' || (link.ok && isClosed(src, link.pos, max))) {
      return link
    }
    const end = spacedFileEnd(src, start, max)
    return end === -1
      ? link
      : { ...link, ok: true, pos: end, str: unescapeAll(src.slice(start, end)) }
  }
}
