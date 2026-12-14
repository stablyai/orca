import type { EditorLineEnding } from '../../../../../../shared/editor/saving/editor-end-of-line'

export function detectDominantEol(text: string): EditorLineEnding {
  if (!text.includes('\r')) {
    return '\n'
  }
  const totalLf = (text.match(/\n/g) ?? []).length
  const crlf = (text.match(/\r\n/g) ?? []).length
  const lfOnly = totalLf - crlf
  return crlf > 0 && crlf >= lfOnly ? '\r\n' : '\n'
}

export function toLf(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

export function restoreEol(lfText: string, eol: EditorLineEnding): string {
  return eol === '\r\n' ? lfText.replace(/\n/g, '\r\n') : lfText
}
