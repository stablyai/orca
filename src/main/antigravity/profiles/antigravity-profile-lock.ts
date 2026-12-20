import { mkdir, stat } from 'node:fs/promises'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { basename, dirname, join } from 'node:path'
import { withFileTransactionLock } from '../../filesystem/file-transaction-lock'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { profileDirectoryIdentity } from './antigravity-profile-paths'

export async function withProfileLock<T>(root: string, file: string, run: () => Promise<T>) {
  const parent = dirname(file)
  const identity = await profileDirectoryIdentity(root)
  const checkRoot = async () => {
    if ((await profileDirectoryIdentity(root)) !== identity) {
      throw new Error('Profile root changed.')
    }
  }
  const options = { create: false, rejectLinks: true }
  if (parent === join(root, '.locks') && !(await lstatIfPresent(parent))) {
    const base = await openPinnedSubdirectory(dirname(root), [basename(root)], options)
    if (!base) {
      throw new Error('Missing profile root.')
    }
    try {
      await base.assertStillContained()
      await checkRoot()
      await mkdir(join(base.dirPath, '.locks'), { mode: 0o700 }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') {
            throw error
          }
        }
      )
    } finally {
      await base.close()
    }
  }
  const segments = [basename(root)]
  if (parent !== root) {
    segments.push(basename(parent))
  }
  await checkRoot()
  const pinned = await openPinnedSubdirectory(dirname(root), segments, options)
  if (!pinned) {
    throw new Error('Missing lock parent.')
  }
  try {
    const info = await stat(pinned.dirPath, { bigint: true })
    const expected = [info.dev, info.ino, info.birthtimeNs].join('-')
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

export function withCredentialLock<T>(dir: string, run: () => Promise<T>) {
  return withProfileLock(dirname(dir), join(dir, '.credential'), run)
}
