import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'

export const STREAM_LOCK_STALE_MS = 60_000

const STREAM_BUSY =
  'Another Orca instance on the device host is streaming this Android device. Connect through that instance, or close its stream and retry.'

async function removeLease(directory: string, marker?: string) {
  if (marker) {
    await rm(join(directory, marker), { force: true })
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
    // POSIX rename would replace an empty directory held by an older desktop.
    if (Date.now() - info.mtimeMs <= STREAM_LOCK_STALE_MS) {
      throw new Error(STREAM_BUSY)
    }
    // Only unlink the observed generation. A replacement or a heartbeat leaves a nonempty directory.
    await removeLease(directory, marker)
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'ENOENT') {
      throw error
    }
  }
}

export async function acquireStreamLease(directory: string, lost: () => void) {
  await reclaimIfStale(directory)
  const staging = await mkdtemp(`${directory}-`)
  let marker = `${randomUUID()}.lease`
  try {
    await writeFile(join(staging, marker), '', { mode: 0o600 })
    await rename(staging, directory)
  } catch (error) {
    await removeLease(staging, marker)
    if (['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(errnoCodeOrUnknown(error))) {
      throw new Error(STREAM_BUSY)
    }
    throw error
  }

  let stopped = false
  let heartbeat: Promise<void> | undefined
  const renew = async () => {
    const next = `${randomUUID()}.lease`
    await rename(join(directory, marker), join(directory, next))
    marker = next
  }
  const timer = setInterval(() => {
    if (!heartbeat && !stopped) {
      heartbeat = renew()
        .catch(() => {
          clearInterval(timer)
          if (!stopped) {
            lost()
          }
        })
        .finally(() => {
          heartbeat = undefined
        })
    }
  }, STREAM_LOCK_STALE_MS / 3).unref()
  return async () => {
    stopped = true
    clearInterval(timer)
    await heartbeat
    await removeLease(directory, marker)
  }
}
