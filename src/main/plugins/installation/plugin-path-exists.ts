import { access } from 'node:fs/promises'

/** Async so the install path never blocks the main process on a filesystem probe. */
export async function pathExists(path: string): Promise<boolean> {
  return access(path)
    .then(() => true)
    .catch(() => false)
}
