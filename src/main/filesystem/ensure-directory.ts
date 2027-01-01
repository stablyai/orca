import { mkdir, stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

/** Creates the folder and its missing parents; an existing folder is fine. */
export async function ensureDirectory(
  directory: string,
  options: { mode?: number } = {}
): Promise<void> {
  try {
    await mkdir(directory, { ...options, recursive: true })
  } catch (error) {
    // Windows reports EPERM for an existing drive root such as R:\, and Bun does not look for the
    // folder after an I/O error as Node does.
    if (!(await stat(directory).catch(() => null))?.isDirectory()) {
      throw error
    }
  }
}

/** A typed path's trailing space is a slip unless a folder really has that name; on Windows none can. */
export async function withoutStrayTrailingSpace(directory: string): Promise<string> {
  const trimmed = directory.trimEnd()
  if (trimmed === directory || process.platform === 'win32') {
    return trimmed
  }
  try {
    return (await stat(directory)).isDirectory() ? directory : trimmed
  } catch (error) {
    // An unreadable folder still has that name: never fall back to its sibling.
    return isDefinitiveAbsence(error) ? trimmed : directory
  }
}
