import { visit } from 'jsonc-parser'
import { withoutByteOrderMark } from '../../../../shared/text/byte-order-mark'

/** Reads manifest.json and messages.json as Chrome does: comments are allowed, trailing commas are not. */
export function parseBrowserExtensionJson(text: string): unknown {
  const source = withoutByteOrderMark(text)
  const parts: string[] = []
  let end = 0
  visit(source, {
    onComment: (offset, length) => {
      const comment = source.slice(offset, offset + length)
      if (comment.startsWith('/*') && (length < 4 || !comment.endsWith('*/'))) {
        throw new Error('A comment is not closed')
      }
      // Not stripComments: it adds a character per comment, which shifts the position JSON.parse reports.
      parts.push(source.slice(end, offset), comment.replace(/[^\r\n]/g, ' '))
      end = offset + length
    }
  })
  return JSON.parse(parts.join('') + source.slice(end))
}

export function parseBrowserExtensionManifest(text: string): Record<string, unknown> {
  const parsed = parseBrowserExtensionJson(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('manifest.json is not an object')
  }
  return Object.fromEntries(Object.entries(parsed))
}
