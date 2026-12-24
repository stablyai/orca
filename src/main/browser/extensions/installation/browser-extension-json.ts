import { stripComments } from 'jsonc-parser'
import { withoutByteOrderMark } from '../../../../shared/text/byte-order-mark'

/** Reads manifest.json and messages.json as Chrome does: comments are allowed, trailing commas are not. */
export function parseBrowserExtensionJson(text: string): unknown {
  // Spaces keep the positions in JSON.parse errors on the line the developer sees.
  const stripped = stripComments(`${withoutByteOrderMark(text)}\n0`, ' ')
  // An unclosed comment, which Chrome refuses, swallows the added 0.
  if (!stripped.endsWith('0')) {
    throw new Error('A comment is not closed')
  }
  return JSON.parse(stripped.slice(0, -1))
}

export function parseBrowserExtensionManifest(text: string): Record<string, unknown> {
  const parsed = parseBrowserExtensionJson(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('manifest.json is not an object')
  }
  return Object.fromEntries(Object.entries(parsed))
}
