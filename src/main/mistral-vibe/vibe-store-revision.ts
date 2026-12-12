import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import {
  wslGatedLstat,
  wslGatedDirectoryNames
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { isVibeSourceFileError, VibeStoredSessionError } from './vibe-stored-session-error'

/** Vibe appends to logs and can repair generation files without republishing CURRENT. */
export async function vibeStoreRevision(directory: string, signal?: AbortSignal) {
  const hash = createHash('sha256')
  const wsl = isWslUncPath(directory)
  let tree: Map<number, Map<string, number>> | undefined
  let remaining = 100_000 - 1
  let mtimeMs = 0
  let sizeBytes = 0
  const visit = async (relative: string, index = 0): Promise<void> => {
    signal?.throwIfAborted()
    const path = join(directory, relative)
    const stat = wsl
      ? await wslGatedLstat(path, 'scan', signal)
      : await lstat(path, { bigint: true })
    if (!stat.isFile() && !stat.isDirectory()) {
      throw new VibeStoredSessionError('Unsupported file in Vibe history store')
    }
    const times = 'ctimeNs' in stat ? [stat.ctimeNs, stat.mtimeNs] : [stat.ctimeMs, stat.mtimeMs]
    hash.update(
      JSON.stringify([
        relative,
        ...[stat.dev, stat.ino, stat.mode, stat.size, ...times].map(String)
      ])
    )
    mtimeMs = Math.max(mtimeMs, Number(stat.mtimeMs))
    if (stat.isFile()) {
      sizeBytes += Number(stat.size)
      return
    }
    const children = tree?.get(index)
    const names = tree
      ? [...(children?.keys() ?? [])]
      : await wslGatedDirectoryNames(path, remaining, 'scan', signal)
    if (!names) {
      throw new VibeStoredSessionError('Vibe conversation exceeds the passive snapshot limit')
    }
    remaining -= names.length
    for (const name of names.sort()) {
      await visit(join(relative, name), children?.get(name))
    }
  }
  try {
    if (process.versions.bun && !wsl) {
      const { boundedBunDirectoryTree } =
        await import('../native-chat/transcript-filesystem/bun-directory-names')
      const observed = await boundedBunDirectoryTree(directory, remaining, 'tree', signal)
      if (!observed) {
        return undefined
      }
      tree = observed
    }
    await visit('')
  } catch (error) {
    signal?.throwIfAborted()
    // A generation reader can still use its selected projection if an unrelated file is inaccessible.
    if (error instanceof VibeStoredSessionError || isVibeSourceFileError(error)) {
      return undefined
    }
    throw error
  }
  return { path: directory, revision: hash.digest('hex'), mtimeMs, sizeBytes }
}
