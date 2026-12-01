import {
  highlightMobileCode,
  MOBILE_FILE_HIGHLIGHT_CHARS,
  type MobileSyntaxSegment
} from '../session-documents/mobile-file-syntax'

type PositionedSegment = MobileSyntaxSegment & { start: number; end: number }

function highlightPrefixEnd(text: string): number {
  if (text.length <= MOBILE_FILE_HIGHLIGHT_CHARS) {
    return text.length
  }
  const boundary = text.lastIndexOf('\n', MOBILE_FILE_HIGHLIGHT_CHARS - 1) + 1
  if (boundary > 0) {
    return boundary
  }
  const limit = MOBILE_FILE_HIGHLIGHT_CHARS
  const last = text.charCodeAt(limit - 1)
  return last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit
}

export function highlightMobileFilePreview(text: string, language: string): PositionedSegment[] {
  // Start from the real lexer origin so a visible block cannot invent syntax inside a multiline token.
  const code = text.slice(0, highlightPrefixEnd(text))
  const { highlighted, segments } = highlightMobileCode(code, language)
  if (!highlighted) {
    return []
  }

  let cursor = 0
  const positioned: PositionedSegment[] = []
  for (const segment of segments) {
    if (!code.startsWith(segment.text, cursor)) {
      return []
    }
    const end = cursor + segment.text.length
    positioned.push({ ...segment, start: cursor, end })
    cursor = end
  }
  return cursor === code.length ? positioned : []
}

export function mobileFilePreviewSyntaxSegments(
  segments: readonly PositionedSegment[],
  text: string,
  start: number,
  end: number
): MobileSyntaxSegment[] | null {
  let low = 0
  let high = segments.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (segments[middle].end <= start) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  let cursor = start
  let colored = false
  const visible: MobileSyntaxSegment[] = []
  for (let index = low; index < segments.length && cursor < end; index++) {
    const segment = segments[index]
    cursor = Math.min(end, segment.end)
    if (segment.kind !== 'plain') {
      colored = true
    }
    visible.push({ kind: segment.kind, text: text.slice(Math.max(start, segment.start), cursor) })
  }
  if (!colored) {
    return null
  }
  if (cursor < end) {
    visible.push({ kind: 'plain', text: text.slice(cursor, end) })
  }
  return visible
}
