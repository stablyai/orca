import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

// Unlink and rename act on the directory entry, even if it is itself a link.
export async function resolveEntryPath(path: string): Promise<string> {
  return join(await realpath(dirname(path)), basename(path))
}
