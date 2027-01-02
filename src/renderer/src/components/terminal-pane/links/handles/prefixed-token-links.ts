const TOKEN_CHAR = /[A-Za-z0-9_-]/

/** Finds ids such as `term_…` that stand alone in a line, up to a length. */
export function extractPrefixedTokenLinks<Link>(
  lineText: string,
  prefix: string,
  maxBodyLength: number,
  toLink: (token: string, startIndex: number, endIndex: number) => Link
): Link[] {
  if (!lineText.includes(prefix)) {
    return []
  }

  const links: Link[] = []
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
    links.push(toLink(token, startIndex, tokenEnd))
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
