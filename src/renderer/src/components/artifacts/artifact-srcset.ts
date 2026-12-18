// HTML consumes a URL through the next ASCII whitespace. Only trailing commas end a URL token.
export async function rewriteArtifactSrcset(
  value: string,
  rewrite: (url: string) => Promise<string>
): Promise<string> {
  const chunks: string[] = []
  let start = 0
  let i = 0
  const space = /[\t\n\f\r ]/
  while (i < value.length) {
    if (value[i] === ',' || space.test(value[i])) {
      i++
      continue
    }
    const urlStart = i
    while (i < value.length && !space.test(value[i])) {
      i++
    }
    let urlEnd = i
    while (value[urlEnd - 1] === ',') {
      urlEnd--
    }
    const url = value.slice(urlStart, urlEnd)
    const replacement = await rewrite(url)
    if (replacement !== url) {
      chunks.push(value.slice(start, urlStart), replacement)
      start = urlEnd
    }
    if (urlEnd < i) {
      continue
    }
    let inParens = false
    while (i < value.length) {
      const char = value[i++]
      if (char === ',' && !inParens) {
        break
      }
      if (char === '(' || char === ')') {
        inParens = char === '('
      }
    }
  }
  chunks.push(value.slice(start))
  return chunks.join('')
}
