const TOKEN_CHAR = /[A-Za-z0-9_-]/

/** Finds ids such as `term_…` that stand alone in a line, up to a length. */
export function extractPrefixedTokenLinks(
  lineText: string,
  prefix: string,
  maxBodyLength: number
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
    if (bodyLength === 0 || bodyLength > maxBodyLength) {
      continue
    }

    const token = lineText.slice(startIndex, tokenEnd)
    if (
      TOKEN_CHAR.test(lineText[startIndex - 1] ?? '') ||
      TOKEN_CHAR.test(lineText[tokenEnd] ?? '')
    ) {
      continue
    }
    links.push({ token, startIndex, endIndex: tokenEnd })
  }
  return links
}

function findPrefixedTokenEnd(lineText: string, startIndex: number): number {
  let index = startIndex
  while (index < lineText.length && TOKEN_CHAR.test(lineText[index])) {
    index += 1
  }
  return index
}
