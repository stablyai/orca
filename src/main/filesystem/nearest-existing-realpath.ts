import { realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'

/** Resolves links through the nearest ancestor that still exists: a deleted file under a symlinked root must not look like it lives elsewhere. */
export async function canonicalPath(path: string): Promise<string> {
  const absolute = resolve(path)
  let existing = absolute
  let real = await realpath(existing).catch(() => null)
  while (real === null && dirname(existing) !== existing) {
    existing = dirname(existing)
    real = await realpath(existing).catch(() => null)
  }
  return real === null ? absolute : join(real, relative(existing, absolute))
}
