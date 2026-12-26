import { chmod, link, mkdir, readdir, rename, stat } from 'node:fs/promises'
import path from 'node:path'
import { hasErrorCode } from '../../../shared/errors/errno-code'
import { CheckpointDiskSpaceError, gitObjectsBytes } from './git-checkpoint-disk-space'

export async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath)
    return true
  } catch {
    return false
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason ?? new Error('Checkpoint object publication aborted')
  }
}

async function linkObjectFile(from: string, to: string): Promise<void> {
  try {
    await link(from, to)
  } catch (error) {
    if (hasErrorCode(error, 'EEXIST')) {
      return
    }
    if (await exists(to)) {
      return
    }
    await rename(from, to)
  }
}

/** Publish quarantined loose objects and packfiles into the shared .git/objects directory. */
export async function publishPrivateGitObjects(
  privateObjects: string,
  sharedObjects: string,
  signal?: AbortSignal,
  mayStore?: (bytes: number) => boolean
): Promise<void> {
  if (mayStore && !mayStore(await gitObjectsBytes(privateObjects, signal))) {
    throw new CheckpointDiskSpaceError('background passes stored too much for this workspace')
  }
  throwIfAborted(signal)
  const directories = (await readdir(privateObjects)).filter(
    (entry) => entry === 'pack' || /^[0-9a-f]{2}$/.test(entry)
  )
  for (const directory of directories) {
    throwIfAborted(signal)
    const source = path.join(privateObjects, directory)
    const destination = path.join(sharedObjects, directory)
    if (!(await exists(destination))) {
      try {
        await mkdir(destination)
        const sourceStat = await stat(source)
        await chmod(destination, sourceStat.mode & 0o7777).catch(() => {})
      } catch (error) {
        if (!hasErrorCode(error, 'EEXIST')) {
          throw error
        }
      }
    }
    const names = await readdir(source)
    if (directory !== 'pack') {
      for (const name of names) {
        throwIfAborted(signal)
        if (/^(?:[0-9a-f]{38}|[0-9a-f]{62})$/.test(name)) {
          await linkObjectFile(path.join(source, name), path.join(destination, name))
        }
      }
      continue
    }
    const files = new Set(names)
    for (const name of names) {
      throwIfAborted(signal)
      if (!/^pack-(?:[0-9a-f]{40}|[0-9a-f]{64})\.pack$/.test(name)) {
        continue
      }
      const base = name.slice(0, -5)
      if (!files.has(`${base}.idx`)) {
        continue
      }
      // Link index metadata before the pack so an interrupted publish never strands an unindexed pack.
      for (const ext of ['.keep', '.promisor', '.rev', '.idx', '.pack']) {
        throwIfAborted(signal)
        const file = `${base}${ext}`
        if (files.has(file)) {
          await linkObjectFile(path.join(source, file), path.join(destination, file))
        }
      }
    }
  }
}
