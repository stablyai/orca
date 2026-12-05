import type { Dirent } from 'node:fs'
import { chmod, copyFile, link, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath)
    return true
  } catch {
    return false
  }
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason ?? new Error('Checkpoint object publication aborted')
  }
}

async function listFilesRecursive(
  dir: string,
  prefix = '',
  signal?: AbortSignal
): Promise<string[]> {
  throwIfAborted(signal)
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return []
    }
    throw error
  }
  const files: string[] = []
  for (const entry of entries) {
    throwIfAborted(signal)
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursive(path.join(dir, entry.name), relative, signal)))
    } else {
      files.push(relative)
    }
  }
  return files
}

/** Publish LFS objects written into the private capture storage before publishing the checkpoint ref. */
export async function publishPrivateLfsObjects(input: {
  target: CheckpointGitTarget
  gitCommonDir: string
  privateLfs: string
  token: string
}): Promise<void> {
  const signal = input.target.signal
  throwIfAborted(signal)
  const source = path.join(input.privateLfs, 'objects')
  const entries = (await listFilesRecursive(source, '', signal)).filter((entry) =>
    /^[0-9a-f]{2}[\\/][0-9a-f]{2}[\\/][0-9a-f]{64}$/.test(entry)
  )
  if (entries.length === 0) {
    return
  }
  const configured = await runCheckpointGit(
    input.target,
    ['config', '--null', '--get', 'lfs.storage'],
    { allowNonZeroExit: true }
  )
  const configuredStorage = configured.stdout.split('\0', 1)[0] ?? ''
  const storage = path.resolve(input.gitCommonDir, configuredStorage || 'lfs')
  for (const entry of entries) {
    throwIfAborted(signal)
    const from = path.join(source, entry)
    const to = path.join(storage, 'objects', entry)
    if (await exists(to)) {
      continue
    }
    await mkdir(path.dirname(to), { recursive: true })
    const partial = `${to}.${input.token}`
    try {
      await rename(from, to)
    } catch (error) {
      if (await exists(to)) {
        continue
      }
      try {
        await copyFile(from, partial)
        await rename(partial, to)
      } catch {
        throw error
      } finally {
        await rm(partial, { force: true }).catch(() => {})
      }
    }
  }
}

async function linkObjectFile(from: string, to: string): Promise<void> {
  try {
    await link(from, to)
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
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
  signal?: AbortSignal
): Promise<void> {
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
        if (errorCode(error) !== 'EEXIST') {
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
