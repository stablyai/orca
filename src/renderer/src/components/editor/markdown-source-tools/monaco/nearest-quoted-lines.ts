// Plain text search: Monaco turns a multi-line quote into a regex, which throws when the quote is large.
export function findNearestQuotedLines(
  lines: readonly string[],
  quote: string,
  startLine: number
): { startLine: number; endLine: number } | undefined {
  const text = lines.join('\n')
  const offset = lines.slice(0, startLine - 1).reduce((sum, line) => sum + line.length + 1, 0)
  const nearest = [text.indexOf(quote, offset), text.lastIndexOf(quote, offset)]
    .filter((match) => match !== -1)
    .map((match) => text.slice(0, match).split('\n').length)
    .sort((a, b) => Math.abs(a - startLine) - Math.abs(b - startLine))
    .at(0)
  return nearest === undefined
    ? undefined
    : { startLine: nearest, endLine: nearest + quote.split('\n').length - 1 }
}
