import {
  highlightMobileCode,
  resolveMobileSyntaxLanguage,
  type MobileHighlightedDiffLine,
  type MobileSyntaxSegment
} from '../session-documents/mobile-file-syntax'
import type { MobileDiffLine } from '../../source-control/review/diff-state/mobile-diff-lines'

type MobileFilePreviewSyntax = {
  language: string
  segments: MobileSyntaxSegment[]
}

function buildMobileFilePreviewSyntax(
  relativePath: string,
  content: string
): MobileFilePreviewSyntax {
  try {
    const language = resolveMobileSyntaxLanguage(relativePath)
    const result = highlightMobileCode(content, language)
    return {
      language,
      segments: result.segments.length > 0 ? result.segments : plainSegments(content)
    }
  } catch {
    return { language: 'plaintext', segments: plainSegments(content) }
  }
}

/** The file as numbered lines for the diff renderer, highlighted as one document so block comments keep their colour. */
export function buildMobileFilePreviewLines(
  relativePath: string,
  content: string
): MobileHighlightedDiffLine<MobileDiffLine>[] {
  const { segments } = buildMobileFilePreviewSyntax(relativePath, content)
  const lines: MobileHighlightedDiffLine<MobileDiffLine>[] = []
  let current: MobileSyntaxSegment[] = []
  const endLine = () => {
    const number = lines.length + 1
    // A CRLF file keeps its \r on each line; drawn, it would be a stray glyph.
    const last = current.at(-1)
    if (last?.text.endsWith('\r')) {
      current[current.length - 1] = { ...last, text: last.text.slice(0, -1) }
    }
    const text = current.map((segment) => segment.text).join('')
    lines.push({
      kind: 'context',
      text,
      oldLineNumber: number,
      newLineNumber: number,
      segments: current.length > 0 ? current : [{ kind: 'plain', text: '' }],
      highlighted: false
    })
    current = []
  }
  for (const segment of segments) {
    const parts = segment.text.split('\n')
    parts.forEach((part, index) => {
      if (index > 0) {
        endLine()
      }
      if (part.length > 0) {
        current.push({ kind: segment.kind, text: part })
      }
    })
  }
  endLine()
  return lines
}

function plainSegments(content: string): MobileSyntaxSegment[] {
  return [{ kind: 'plain', text: content }]
}
