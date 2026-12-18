import { lstat, readlink, realpath } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

export async function lstatIfPresent(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

const MAX_LINK_HOPS = 8

/** The file `path` names after its dotfile symlinks, even while that file is held aside. */
export async function publishedPath(path: string): Promise<string> {
  let current = path
  for (let hop = 0; ; hop++) {
    if (!(await lstatIfPresent(current))?.isSymbolicLink()) {
      return current
    }
    if (hop === MAX_LINK_HOPS) {
      throw Object.assign(new Error(`Too many symbolic links: ${path}`), { code: 'ELOOP' })
    }
    // A relative link is read from its folder's real place, which may itself be a link.
    current = resolve(await realpath(dirname(current)), await readlink(current))
  }
}
