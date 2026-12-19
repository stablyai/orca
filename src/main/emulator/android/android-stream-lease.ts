import { maintainDirectoryLock } from '../../../shared/filesystem/file-lock'
import { randomUUID } from 'node:crypto'
import fs, { mkdir, readdir, unlink, rmdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'

export const STREAM_LOCK_STALE_MS = 60_000

const STREAM_BUSY =
  'Another Orca instance on the device host is streaming this Android device. Connect through that instance, or close its stream and retry.'

async function removeLease(directory: string, marker?: string) {
  if (marker) {
    try {
      await unlink(join(directory, marker))
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'ENOENT') {
        return
      }
      throw error
    }
  }
  try {
    await rmdir(directory)
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(errnoCodeOrUnknown(error))) {
      throw error
    }
  }
}

async function reclaimIfStale(directory: string) {
  try {
    const entries = await readdir(directory)
    const marker = entries[0]
    if (entries.length > 1 || (marker && !/^[a-f0-9-]{36}\.lease$/.test(marker))) {
      throw new Error(STREAM_BUSY)
    }
    const info = await stat(directory)
    if (Date.now() - info.mtimeMs <= STREAM_LOCK_STALE_MS) {
      throw new Error(STREAM_BUSY)
    }
    // Only unlink the observed generation. A replacement leaves a nonempty directory.
    await removeLease(directory, marker)
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'ENOENT') {
      throw error
    }
  }
}

export async function acquireStreamLease(directory: string, lost: () => void) {
  await reclaimIfStale(directory)

  const marker = `${randomUUID()}.lease`
  try {
    // mkdir cannot replace an empty lock just acquired by a legacy desktop.
    await mkdir(directory, { mode: 0o700 })
  } catch (error) {
    if (['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(errnoCodeOrUnknown(error))) {
      throw new Error(STREAM_BUSY)
    }
    throw error
  }

  const path = join(directory, marker)
  try {
    await fs.writeFile(path, '', { mode: 0o600, flag: 'wx' })
  } catch (error) {
    // Only roll back an empty directory before the marker exists.
    await removeLease(directory)
    throw error
  }
  try {
    // Two stale reclaimers can replace an empty directory between mkdir and writeFile.
    const entries = await readdir(directory)
    if (entries.length !== 1 || entries[0] !== marker) {
      throw new Error(STREAM_BUSY)
    }
    const assertOwned = async () => {
      await stat(path)
    }
    const release = await maintainDirectoryLock(directory, {
      filePath: directory,
      // Refresh the directory for older desktops, but only our marker identifies this owner.
      ownershipPath: path,
      updateMs: STREAM_LOCK_STALE_MS / 3,
      onCompromised: lost,
      remove: () => removeLease(directory, marker)
    })
    return Object.assign(release, { assertOwned })
  } catch (error) {
    await removeLease(directory, marker)
    throw error
  }
}
