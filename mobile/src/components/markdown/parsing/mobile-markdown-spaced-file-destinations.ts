import type MarkdownIt from 'markdown-it'
import {
  isSpacedFileDestination,
  isWindowsRouteDestination,
  spacedDestinationReader,
  windowsFileTailReader,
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
  function fileEnd(src: string, start: number, max: number, windows: boolean): number {
    const read = spacedDestinationReader()
    let checkTitle = windows
    const fileTail = windowsFileTailReader(src, start, max)
    for (let pos = start; pos < max; pos += 1) {
      const code = src.charCodeAt(pos)
      const step = read(code, checkTitle)
      if (step === 'title') {
        if (isClosed(src, pos, max)) {
          if (isWindowsRouteDestination(src.slice(start, pos))) {
            return pos
          }
          checkTitle = false
        }
        if (code !== 32) {
          return -1
        }
        continue
      }
      if (step === 'escapedEnd' && fileTail(pos)) {
        continue
      }
      if (step !== 'more') {
        return step === 'none' ? -1 : pos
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
    const windows = WINDOWS_DRIVE_PREFIX.test(src.slice(start, start + 3))
    if (closed && !windows) {
      return link
    }
    const end = fileEnd(src, start, max, windows)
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
