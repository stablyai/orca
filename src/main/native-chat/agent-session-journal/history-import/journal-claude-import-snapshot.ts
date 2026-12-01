import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  opendir,
  readdir,
  rm,
  rmdir,
  stat,
  type FileHandle
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import {
  adoptedSourceChanged,
  sameAdoptedInode,
  sameAdoptedTimes,
  type AdoptedSourceWitness
} from './journal-adopted-source-witness'

const SNAPSHOT_PREFIX = 'import-'
const READ_BYTES = 256 * 1024

export function claudeImportSnapshotDirectory(stateDirectory: string): string {
  return join(stateDirectory, 'claude-import-snapshots')
}

export async function removeEmptyClaudeImportRoots(
  directory: string,
  startupTime: number,
  signal: AbortSignal
): Promise<void> {
  if (signal.aborted) {
    return
  }
  const jobs = await opendir(directory).catch(() => undefined)
  if (!jobs) {
    return
  }
  try {
    while (!signal.aborted) {
      const job = await jobs.read()
      if (!job || signal.aborted) {
        return
      }
      if (job.isDirectory() && /^import-[A-Za-z0-9]{6}$/.test(job.name)) {
        const path = join(directory, job.name)
        const info = await lstat(path).catch(() => undefined)
        // A live capture can create its root after the writer is ready.
        if (info?.isDirectory() && info.birthtimeMs > 0 && info.birthtimeMs < startupTime) {
          await removeEmptySnapshotTree(path, signal)
        }
      }
    }
  } finally {
    await jobs.close()
  }
}

async function removeEmptySnapshotTree(directory: string, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return
  }
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  if (entries.some((entry) => !entry.isDirectory())) {
    return
  }
  for (const entry of entries) {
    if (signal?.aborted) {
      return
    }
    await removeEmptySnapshotTree(join(directory, entry.name), signal)
  }
  if (!signal?.aborted) {
    await rmdir(directory).catch(() => {})
  }
}

export async function openClaudeImportSnapshot(path: string, directory: string, sessionId: string) {
  const handle = await open(path, 'r')
  try {
    const initial = await handle.stat({ bigint: true })
    const initialPath = await stat(path, { bigint: true }).catch(() => undefined)
    if (
      !initial.isFile() ||
      !initialPath?.isFile() ||
      !sameAdoptedInode(initial, initialPath) ||
      initialPath.size < initial.size
    ) {
      throw adoptedSourceChanged()
    }
    const cutoff = initial.size
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const root = await mkdtemp(join(directory, SNAPSHOT_PREFIX))
    const project = join(root, 'projects', basename(dirname(path)))
    const snapshotPath = join(project, `${sessionId}.jsonl`)
    let digest: string | undefined
    let proof: AdoptedSourceWitness | undefined
    return { root, path: snapshotPath, copy, prove, close }

    async function copy(observe: (chunk: Buffer) => void, signal?: AbortSignal) {
      await mkdir(project, { recursive: true, mode: 0o700 })
      const hash = createHash('sha256')
      const bytes = readPrefix(handle, cutoff, signal)
      await pipeline(
        async function* () {
          for await (const chunk of bytes) {
            hash.update(chunk)
            observe(chunk)
            yield chunk
          }
        },
        createWriteStream(snapshotPath, { flags: 'wx', mode: 0o600 }),
        { signal }
      )
      digest = hash.digest('hex')
    }

    async function prove(signal?: AbortSignal): Promise<AdoptedSourceWitness> {
      proof = undefined
      const before = await handle.stat({ bigint: true })
      const hash = createHash('sha256')
      for await (const chunk of readPrefix(handle, cutoff, signal)) {
        hash.update(chunk)
      }
      const current = await handle.stat({ bigint: true })
      const currentPath = await stat(path, { bigint: true }).catch(() => undefined)
      if (
        hash.digest('hex') !== digest ||
        !currentPath?.isFile() ||
        !sameAdoptedInode(initial, current) ||
        !sameAdoptedInode(current, currentPath) ||
        current.size < cutoff ||
        currentPath.size < cutoff ||
        (before.size === current.size && !sameAdoptedTimes(before, current)) ||
        (currentPath.size === current.size && !sameAdoptedTimes(current, currentPath))
      ) {
        throw adoptedSourceChanged()
      }
      proof = {
        path,
        provedSize: currentPath.size,
        dev: currentPath.dev,
        ino: currentPath.ino,
        mtimeNs: currentPath.mtimeNs,
        ctimeNs: currentPath.ctimeNs
      }
      return proof
    }

    async function close(signal: AbortSignal) {
      try {
        if (signal.aborted || !proof) {
          return
        }
        const current = await stat(path, { bigint: true }).catch(() => undefined)
        if (
          !signal.aborted &&
          current?.isFile() &&
          sameAdoptedInode(proof, current) &&
          current.size === proof.provedSize &&
          sameAdoptedTimes(current, proof)
        ) {
          await rm(snapshotPath)
        }
      } catch {
        // Retain the private copy when source coverage cannot be proved.
      } finally {
        await handle.close()
        await removeEmptySnapshotTree(root)
      }
    }
  } catch (error) {
    await handle.close()
    throw error
  }
}

async function* readPrefix(handle: FileHandle, cutoff: bigint, signal?: AbortSignal) {
  let position = 0n
  while (position < cutoff) {
    signal?.throwIfAborted()
    const left = cutoff - position
    const buffer = Buffer.allocUnsafe(left > READ_BYTES ? READ_BYTES : Number(left))
    const { bytesRead } = await handle.read({ buffer, position })
    if (bytesRead === 0) {
      throw adoptedSourceChanged()
    }
    position += BigInt(bytesRead)
    yield buffer.subarray(0, bytesRead)
  }
}
