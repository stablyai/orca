import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const DIGITS_RE = /^\d+$/

/** Immutable artifact from the initial transition to SQLite authority. */
export function profileStateJsonExportPath(dataFile: string, revision: number): string {
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error('Profile state export revision must be a positive safe integer')
  }
  return `${dataFile}.sqlite-export.${revision}.json`
}

/** Newest-first rollback artifacts, available even if SQLite cannot open. */
export function profileStateJsonExportPaths(dataFile: string): readonly string[] {
  const directory = dirname(dataFile)
  if (!existsSync(directory)) {
    return []
  }
  return parseProfileStateJsonExportPaths(dataFile, readdirSync(directory))
}

/** The same, from the names in the data file's directory. */
export function parseProfileStateJsonExportPaths(
  dataFile: string,
  entries: string[]
): readonly string[] {
  const directory = dirname(dataFile)
  const prefix = `${basename(dataFile)}.sqlite-export.`
  const found: { path: string; revision: number }[] = []
  for (const name of entries) {
    if (!name.startsWith(prefix) || !name.endsWith('.json')) {
      continue
    }
    const digits = name.slice(prefix.length, -'.json'.length)
    if (!DIGITS_RE.test(digits)) {
      continue
    }
    const revision = Number(digits)
    if (Number.isSafeInteger(revision) && revision > 0) {
      found.push({ path: join(directory, name), revision })
    }
  }
  found.sort((left, right) => right.revision - left.revision)
  return found.map(({ path }) => path)
}
