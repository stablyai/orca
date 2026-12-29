import type MarkdownIt from 'markdown-it'
import {
  isSpacedFileDestination,
  isWindowsRouteDestination,
  spacedDestinationReader,
  WINDOWS_DRIVE_PREFIX
} from '../../../../../src/shared/markdown/markdown-spaced-file-destination'

type ParseLinkDestination = MarkdownIt['helpers']['parseLinkDestination']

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
  /** Where the file path at `start` meets its `)`, or -1. */
  function fileEnd(src: string, start: number, max: number): number {
    let beforeSpace = WINDOWS_DRIVE_PREFIX.test(src.slice(start, start + 3))
    const read = spacedDestinationReader()
    for (let pos = start; pos < max; pos += 1) {
      if (beforeSpace && src.charCodeAt(pos) <= 32) {
        beforeSpace = false
        if (isWindowsRouteDestination(src.slice(start, pos)) && isClosed(src, pos, max)) {
          return pos
        }
      }
      const step = read(src.charCodeAt(pos))
      if (step !== 'more') {
        return step === 'end' ? pos : -1
      }
    }
    return -1
  }

  return (src, start, max) => {
    const link = parseLinkDestination(src, start, max)
    // `(` leaves out `[label]: destination` definitions, which read through here too.
    if (src[start - 1] !== '(') {
      return link
    }
    const closed = link.ok && isClosed(src, link.pos, max)
    if (closed && !WINDOWS_DRIVE_PREFIX.test(src.slice(start, start + 3))) {
      return link
    }
    const end = fileEnd(src, start, max)
    if (end === -1) {
      return link
    }
    const path = src.slice(start, end)
    if (!isWindowsRouteDestination(path) && (closed || !isSpacedFileDestination(path))) {
      return link
    }
    return { ...link, ok: true, pos: end, str: unescapeAll(path) }
  }
}
