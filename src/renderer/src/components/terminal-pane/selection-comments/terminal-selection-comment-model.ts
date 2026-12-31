type TerminalSelectionPoint = {
  x: number
  y: number
}

export type TerminalSelectionRange = {
  start: TerminalSelectionPoint
  end: TerminalSelectionPoint
}

export type TerminalSelectionComment = {
  id: string
  quote: string
  comment: string
  startLine: number
  endLine: number
  createdAt: number
  updatedAt: number
}

export type TerminalSelectionCommentDraft =
  | {
      mode: 'create'
      quote: string
      startLine: number
      endLine: number
      selectionRange: TerminalSelectionRange
      text: string
    }
  | {
      mode: 'edit'
      commentId: string
      quote: string
      startLine: number
      endLine: number
      selectionRange: TerminalSelectionRange | null
      text: string
    }

/** Orders selection endpoints top-to-bottom, left-to-right regardless of drag direction. */
export function normalizeSelectionRange(range: TerminalSelectionRange): TerminalSelectionRange {
  const reversed =
    range.start.y > range.end.y || (range.start.y === range.end.y && range.start.x > range.end.x)
  return reversed
    ? {
        start: { x: range.end.x, y: range.end.y },
        end: { x: range.start.x, y: range.start.y }
      }
    : {
        start: { x: range.start.x, y: range.start.y },
        end: { x: range.end.x, y: range.end.y }
      }
}

/** Normalizes line endings and trims trailing blank space while keeping internal indentation intact. */
export function normalizeSelectedQuote(raw: string): string {
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\s+$/, '')
  return normalized.trim().length === 0 ? '' : normalized
}
