export const WINDOWS_LISTENER_MARKER = ':0 '

const MAX_CANDIDATES = 4096
const MIN_TABLE_LENGTH = 64 * 1024

// Transfer only lines the parser would consider, without splitting large connection tables.
export function compactWindowsNetstat(output: string): string {
  if (output.length < MIN_TABLE_LENGTH) {
    return output
  }
  const lines: string[] = []
  let offset = 0
  while (offset < output.length) {
    const marker = output.indexOf(WINDOWS_LISTENER_MARKER, offset)
    if (marker === -1) {
      break
    }
    const start = output.lastIndexOf('\n', marker) + 1
    const end = output.indexOf('\n', marker)
    lines.push(output.slice(start, end === -1 ? output.length : end))
    if (lines.length >= MAX_CANDIDATES) {
      return output
    }
    offset = end === -1 ? output.length : end + 1
  }
  return lines.join('\n')
}
