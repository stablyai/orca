import fs from 'node:fs/promises'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * `read()`, once the bindings file is missing or parses to bindings the store can read. Reads fall
 * back to an empty file, so without this a write would replace bindings it couldn't read.
 */
export async function readBindingsForWrite<T>(
  filePath: string,
  read: () => Promise<T>
): Promise<T> {
  let raw: string
  try {
    raw = await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return read()
    }
    throw error
  }
  const parsed: unknown = JSON.parse(raw)
  const bindings = isObject(parsed) ? (parsed.bindings ?? []) : null
  if (
    !Array.isArray(bindings) ||
    !bindings.every((entry) => isObject(entry) && isObject(entry.value))
  ) {
    throw new Error('Project secret bindings file is unreadable; not replacing it')
  }
  return read()
}
