import { stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { profileDirectoryIdentity } from './antigravity-profile-paths'

export async function withProfileLock<T>(root: string, file: string, run: () => Promise<T>) {
  const [parent, identity] = [dirname(file), await profileDirectoryIdentity(root)]
  const checkRoot = async () => {
    if ((await profileDirectoryIdentity(root)) !== identity) {
      throw new Error('Profile root changed.')
    }
  }
  const segments = parent === root ? [basename(root)] : [basename(root), basename(parent)]
  await checkRoot()
  const opts = { create: false, rejectLinks: true }
  const pinned = await openPinnedSubdirectory(dirname(root), segments, opts)
  if (!pinned) {
    throw new Error('Missing lock parent.')
  }
  try {
    const { dev, ino, birthtimeNs } = await stat(pinned.dirPath, { bigint: true })
    const expected = [dev, ino, birthtimeNs].join('-')
    const checkParent = async () => {
      await checkRoot()
      await pinned.assertStillContained()
      if ((await profileDirectoryIdentity(parent)) !== expected) {
        throw new Error('Profile lock parent changed.')
      }
    }
    return await withFileTransactionLock(join(pinned.dirPath, basename(file)), run, { checkParent })
  } finally {
    await pinned.close()
  }
}
export const withCredentialLock = <T>(dir: string, run: () => Promise<T>) =>
  withProfileLock(dirname(dir), join(dir, '.credential'), run)
