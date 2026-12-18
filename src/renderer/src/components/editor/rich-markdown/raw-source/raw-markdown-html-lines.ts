export function findLineEnd(content: string, start: number): number {
  const newlineIndex = content.indexOf('\n', start)
  return newlineIndex === -1 ? content.length : newlineIndex
}

// The line's content without a CRLF's trailing \r.
export function findLineContentEnd(content: string, start: number): number {
  const lineEnd = findLineEnd(content, start)
  return content[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd
}

function isLineOnlyHtml(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.startsWith('<')) {
    return false
  }

  if (trimmed.startsWith('<!--')) {
    return trimmed.includes('-->')
  }

  return /^<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*?)?\/?>$/.test(trimmed)
}

export function matchBlockHtml(content: string, start: number): string | null {
  // Keep a CRLF's CR outside the envelope so CRLF and LF sources parse to the same node.
  const lineEnd = findLineContentEnd(content, start)
  const line = content.slice(start, lineEnd)
  return isLineOnlyHtml(line) ? line : null
}
