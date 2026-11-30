import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { join } from 'node:path'

/** A file the build emits beside the main bundle; callers can sit one level down in chunks/. */
export function findBundledMainFile(fileName: string): string | undefined {
  return [join(__dirname, fileName), join(__dirname, '..', fileName)].find((candidate) =>
    existsSync(candidate)
  )
}

/** Async counterpart to findBundledMainFile for runtime paths. */
export async function findBundledMainFileAsync(fileName: string): Promise<string | undefined> {
  for (const candidate of [join(__dirname, fileName), join(__dirname, '..', fileName)]) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // Try next candidate.
    }
  }
  return undefined
}
