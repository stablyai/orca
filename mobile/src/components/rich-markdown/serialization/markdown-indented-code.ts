// One code indent: four spaces, or a tab after up to three spaces (CommonMark tab stops are four columns).
const INDENT = /^(?: {4}| {0,3}\t)/

/** A CommonMark indented code block at `start`: indented or blank lines, less one indent, without trailing blanks. */
export function readIndentedCode(
  lines: readonly string[],
  start: number
): { code: string; end: number } | null {
  const first = lines[start] ?? ''
  if (!INDENT.test(first) || !first.trim()) {
    return null
  }
  let end = start
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (!line.trim()) {
      // Blank lines join only when more code follows, so an indented blank can't end the block.
      continue
    }
    if (!INDENT.test(line)) {
      break
    }
    end = index + 1
  }
  const code = lines.slice(start, end).map((line) => line.replace(INDENT, ''))
  return { code: code.join('\n'), end }
}
