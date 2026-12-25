/** The first few JSON paths where the parsed manifest differs from the export, for the log. */
export function differingPaths(
  left: unknown,
  right: unknown,
  path = '$',
  found: string[] = []
): string[] {
  if (found.length >= 8) {
    return found
  }
  if (!isJsonRecord(left) || !isJsonRecord(right)) {
    if (JSON.stringify(left) !== JSON.stringify(right)) {
      found.push(path)
    }
    return found
  }
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  for (const key of keys) {
    // Array indexes are folded so one dropped field names its shape, not every row.
    const step = Array.isArray(left) ? `${path}[]` : `${path}.${key}`
    const before = found.length
    differingPaths(left[key], right[key], step, found)
    if (Array.isArray(left) && found.length > before) {
      return found
    }
  }
  return found
}

// Arrays included: their indexes are keys like any record's.
function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
