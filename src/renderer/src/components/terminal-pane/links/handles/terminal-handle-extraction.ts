export type ParsedTerminalHandleLink = {
  handle: string
  startIndex: number
  endIndex: number
}

export const TERMINAL_HANDLE_PREFIX = 'term_'
const MAX_TERMINAL_HANDLE_BODY_LENGTH = 128
const TERMINAL_HANDLE_BOUNDARY_CHAR = /[A-Za-z0-9_-]/

export function extractTerminalHandleLinks(lineText: string): ParsedTerminalHandleLink[] {
  return extractPrefixedTokenLinks(lineText, TERMINAL_HANDLE_PREFIX).map((link) => ({
    handle: link.token,
    startIndex: link.startIndex,
    endIndex: link.endIndex
  }))
}

function extractPrefixedTokenLinks(
  lineText: string,
  prefix: string
): { token: string; startIndex: number; endIndex: number }[] {
  if (!lineText.includes(prefix)) {
    return []
  }

  const links: { token: string; startIndex: number; endIndex: number }[] = []
  let searchStart = 0
  while (searchStart < lineText.length) {
    const startIndex = lineText.indexOf(prefix, searchStart)
    if (startIndex === -1) {
      break
    }

    const bodyStart = startIndex + prefix.length
    const tokenEnd = findPrefixedTokenEnd(lineText, bodyStart)
    searchStart = Math.max(tokenEnd, bodyStart + 1)
    const bodyLength = tokenEnd - bodyStart
    if (bodyLength === 0 || bodyLength > MAX_TERMINAL_HANDLE_BODY_LENGTH) {
      continue
    }

    const token = lineText.slice(startIndex, tokenEnd)
    if (
      TERMINAL_HANDLE_BOUNDARY_CHAR.test(lineText[startIndex - 1] ?? '') ||
      TERMINAL_HANDLE_BOUNDARY_CHAR.test(lineText[tokenEnd] ?? '')
    ) {
      continue
    }
    links.push({ token, startIndex, endIndex: tokenEnd })
  }
  return links
}

function findPrefixedTokenEnd(lineText: string, startIndex: number): number {
  let index = startIndex
  while (index < lineText.length && TERMINAL_HANDLE_BOUNDARY_CHAR.test(lineText[index])) {
    index += 1
  }
  return index
}
