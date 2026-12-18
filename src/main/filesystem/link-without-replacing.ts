import { link, lstat, readlink, symlink } from 'node:fs/promises'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'

/** False when `to` exists. A symlink stays one: macOS's link() would follow it. */
export async function linkWithoutReplacing(from: string, to: string): Promise<boolean> {
  try {
    await ((await lstat(from)).isSymbolicLink()
      ? symlink(await readlink(from), to)
      : link(from, to))
    return true
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'EEXIST') {
      return false
    }
    throw error
  }
}
