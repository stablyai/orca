import { sliceAtCodeUnitLimit } from '../../../../src/shared/text/surrogate-safe-text-slice'

const MASKED_TEXT_MAX_CHARS = 160

const PATH_PREFIX = /(^|[\s'"`([=:,])(?:~?\/|[A-Za-z]:[\\/]|\\\\)[^\s)'"`\]]+/g
const PATH_SEPARATOR = /[\\/]/
const NEW_PATH_START = /^(?:~?\/|[A-Za-z]:[\\/]|\\\\)/
const PATH_TOKEN_END = /[\s)'"`\]]/

// Continue through space-separated words up to the last word that still holds a separator, as in
// C:\Users\John Doe Smith\x. A word with a separator extends the path; one word without a separator may
// be part of a multi-word folder name, but two in a row end the path. Never swallow the next absolute path.
function maskAbsolutePaths(text: string): string {
  let masked = ''
  let copied = 0
  PATH_PREFIX.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = PATH_PREFIX.exec(text)) !== null) {
    const lead = match[1]!
    let end = match.index + match[0].length
    let cursor = end
    let candidateEnd = end
    let plainWords = 0
    while (text[cursor] === ' ') {
      let tokenStart = cursor + 1
      while (text[tokenStart] === ' ') tokenStart += 1
      let tokenEnd = tokenStart
      while (tokenEnd < text.length && !PATH_TOKEN_END.test(text[tokenEnd]!)) tokenEnd += 1
      if (tokenEnd === tokenStart) break
      const token = text.slice(tokenStart, tokenEnd)
      if (NEW_PATH_START.test(token)) break
      if (PATH_SEPARATOR.test(token)) {
        candidateEnd = tokenEnd
        plainWords = 0
      } else if (++plainWords > 1) {
        break
      }
      cursor = tokenEnd
    }
    end = candidateEnd
    masked += text.slice(copied, match.index) + lead + '[path]'
    copied = end
    PATH_PREFIX.lastIndex = end
  }
  return masked + text.slice(copied)
}

// Mask paths/file URLs before clamping; page and schema text can quote user locations.
export function maskUserText(text: string): string {
  const masked = maskAbsolutePaths(text.replace(/file:\/\/[^\s)'"`\]]+/g, '[path]'))
  return masked.length > MASKED_TEXT_MAX_CHARS
    ? `${sliceAtCodeUnitLimit(masked, MASKED_TEXT_MAX_CHARS)}…`
    : masked
}
