const INDENT = /^(?: {4}|\t)/

/** A CommonMark indented code block at `start`: indented or blank lines, less one indent, without trailing blanks. */
export function readIndentedCode(
  lines: readonly string[],
  start: number
): { code: string; end: number } | null {
  if (!INDENT.test(lines[start] ?? '')) {
    return null
  }
  let end = start
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (INDENT.test(line)) {
      end = index + 1
    } else if (line.trim()) {
      break
    }
  }
  const code = lines.slice(start, end).map((line) => line.replace(INDENT, ''))
  return { code: code.join('\n'), end }
}
