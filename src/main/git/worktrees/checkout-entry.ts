import { stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { readCheckoutMarkerFile } from '../../filesystem/checkout-marker-file'
import { lstatBigInt } from '../../filesystem/asar-transparent-fs'
import { isPathAbsentError } from '../../filesystem/local-file-io/filesystem-path-containment'
import { isWslBackedPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known'

/** Git's own record of a linked checkout. It stays through a move or repair and goes with a removal. */
export type CheckoutEntry = {
  /** `<repository>/worktrees/<name>`. */
  path: string
  /** Which repository folder that was; another clone at the same place says nothing about it. */
  repository: string
}

export async function readCheckoutEntry(checkoutPath: string): Promise<CheckoutEntry | null> {
  if (isWslBackedPath(checkoutPath)) {
    return null
  }
  try {
    const markerPath = join(checkoutPath, '.git')
    const marker = await readCheckoutMarkerFile(markerPath, await lstatBigInt(markerPath))
    const path = marker.kind === 'file' ? resolve(checkoutPath, marker.gitdir) : null
    if (!path || basename(dirname(path)) !== 'worktrees') {
      return null
    }
    await stat(path)
    return { path, repository: await folderIdentity(repositoryOf(path)) }
  } catch {
    return null
  }
}

/** Whether Git dropped this entry from the very repository that held it. */
export async function isCheckoutEntryGone({ path, repository }: CheckoutEntry): Promise<boolean> {
  try {
    const gone = await stat(path).then(() => false, isPathAbsentError)
    return gone && (await folderIdentity(repositoryOf(path))) === repository
  } catch {
    return false
  }
}

function repositoryOf(entryPath: string): string {
  return dirname(dirname(entryPath))
}

async function folderIdentity(path: string): Promise<string> {
  const { dev, ino, birthtimeNs } = await stat(path, { bigint: true })
  return `${dev}:${ino}:${birthtimeNs}`
}
