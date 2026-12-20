export const WINDOWS_LISTENER_MARKER = ':0 '

const MIN_TABLE_LENGTH = 64 * 1024
const MAX_RETAINED_LENGTH = 128 * 1024
const MAX_RUNS = 2048

// Keep whole runs of adjacent candidate lines. Dense tables need no per-line slices.
export function compactWindowsNetstat(output: string): string {
  if (output.length < MIN_TABLE_LENGTH) {
    return output
  }
  const limit = Math.min(output.length / 2, MAX_RETAINED_LENGTH)
  const runs: string[] = []
  let kept = 0
  let runStart = 0
  let offset = 0
  while (offset < output.length) {
    const marker = output.indexOf(WINDOWS_LISTENER_MARKER, offset)
    if (marker === -1) {
      break
    }
    const start = output.lastIndexOf('\n', marker) + 1
    const newline = output.indexOf('\n', marker)
    const next = newline === -1 ? output.length : newline + 1
    kept += next - start
    if (kept > limit) {
      return output
    }
    if (start !== offset) {
      if (runStart < offset) {
        if (runs.length === MAX_RUNS - 1) {
          return output
        }
        runs.push(output.slice(runStart, offset))
      }
      runStart = start
    }
    offset = next
  }
  if (!runs.length) {
    return output.slice(runStart, offset)
  }
  runs.push(output.slice(runStart, offset))
  return runs.join('')
}
