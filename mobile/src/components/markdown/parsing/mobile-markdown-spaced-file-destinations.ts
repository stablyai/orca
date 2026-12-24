import type MarkdownIt from 'markdown-it'
import { scanSpacedFileDestination } from '../../../../../src/shared/markdown/markdown-spaced-file-destination'

/** Parses bare Markdown image and link destinations for local file paths containing spaces (e.g. macOS Application Support). */
export function mobileMarkdownSpacedFileDestinations(markdown: MarkdownIt): void {
  const baseParseLinkDestination = markdown.helpers.parseLinkDestination
  markdown.helpers.parseLinkDestination = (str, pos, max) => {
    const spaced = scanSpacedFileDestination(str, pos, max)
    if (spaced) {
      return { ok: true, pos: spaced.end, lines: 0, str: spaced.destination }
    }
    return baseParseLinkDestination(str, pos, max)
  }
}
