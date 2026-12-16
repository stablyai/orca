import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

// Unlink and recursive removal act on the directory entry, even if it is itself a link.
export async function resolveHookEntryPath(path: string): Promise<string> {
  return join(await realpath(dirname(path)), basename(path))
}

export async function existingHookTarget(
  path: string,
  kind: 'entry' | 'config'
): Promise<string | null> {
  try {
    if (kind === 'entry') {
      const target = await resolveHookEntryPath(path)
      await lstat(target)
      return target
    }
    // The JSON writers follow a symlink at the leaf before replacing the file.
    return await realpath(path)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}
