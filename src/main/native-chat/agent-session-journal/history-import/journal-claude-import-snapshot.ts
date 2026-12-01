import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, type BigIntStats } from 'node:fs'
import { mkdir, open, rm, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import {
  adoptedSourceChanged,
  sameAdoptedInode,
  sameAdoptedTimes,
  type AdoptedSourceWitness
} from './journal-adopted-source-witness'
import {
  handlesMatchPrefix,
  removeEmptySnapshotTree,
  snapshotSourceUnchanged,
  SNAPSHOT_META_FILE,
  type SnapshotMeta
} from './journal-claude-import-snapshot-reclaim'

export { reclaimClaudeImportSnapshots } from './journal-claude-import-snapshot-reclaim'

const READ_BYTES = 256 * 1024

export function claudeImportSnapshotDirectory(stateDirectory: string): string {
  return join(stateDirectory, 'claude-import-snapshots')
}

export async function openClaudeImportSnapshot(
  path: string,
  directory: string,
  sessionId: string,
  snapshotName = `import-${randomUUID()}`
) {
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
    const root = join(directory, snapshotName)
    await mkdir(root, { mode: 0o700 })
    const bucket = basename(dirname(path))
    const snapshotRelPath = join('projects', bucket, `${sessionId}.jsonl`)
    const project = join(root, 'projects', bucket)
    const snapshotPath = join(root, snapshotRelPath)
    const metaPath = join(root, SNAPSHOT_META_FILE)
    await writeFile(
      metaPath,
      JSON.stringify({ version: 1, sourcePath: path, snapshotRelPath } satisfies SnapshotMeta),
      { flag: 'wx', mode: 0o600 }
    )
    let digest: string | undefined
    let proof: AdoptedSourceWitness | undefined
    let copiedBytes = 0n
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
            copiedBytes += BigInt(chunk.length)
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

    async function close(signal: AbortSignal): Promise<boolean> {
      try {
        if (await canSafelyRemoveSnapshot(signal)) {
          await rm(snapshotPath, { force: true })
          await rm(metaPath, { force: true })
          return true
        }
      } catch {
        // Retain the private copy when source coverage cannot be proved.
      } finally {
        await handle.close()
        await removeEmptySnapshotTree(root)
      }
      return false
    }

    async function sourceMatchesSnapshot(
      sourceInfo: BigIntStats,
      signal: AbortSignal
    ): Promise<boolean> {
      let snapHandle: FileHandle | undefined
      try {
        snapHandle = await open(snapshotPath, 'r')
        const snapInfo = await snapHandle.stat({ bigint: true })
        if (!snapInfo.isFile() || sourceInfo.size < snapInfo.size) {
          return false
        }
        if (!(await handlesMatchPrefix(handle, snapHandle, snapInfo.size, signal))) {
          return false
        }
        return await snapshotSourceUnchanged(path, sourceInfo)
      } finally {
        await snapHandle?.close().catch(() => {})
      }
    }

    async function canSafelyRemoveSnapshot(signal: AbortSignal): Promise<boolean> {
      if (proof) {
        const current = await stat(path, { bigint: true }).catch(() => undefined)
        if (
          !current?.isFile() ||
          !sameAdoptedInode(proof, current) ||
          current.size < proof.provedSize
        ) {
          return false
        }
        if (current.size === proof.provedSize && sameAdoptedTimes(proof, current)) {
          return true
        }
        if (signal.aborted) {
          return false
        }
        return await sourceMatchesSnapshot(current, signal)
      }
      if (copiedBytes === 0n) {
        return true
      }
      const current = await handle.stat({ bigint: true }).catch(() => undefined)
      const currentPath = await stat(path, { bigint: true }).catch(() => undefined)
      if (
        !current?.isFile() ||
        !currentPath?.isFile() ||
        !sameAdoptedInode(initial, current) ||
        !sameAdoptedInode(current, currentPath)
      ) {
        return false
      }
      // O(1) untouched-source check: safe on refusal, cancel and quit without a full-file reread.
      if (currentPath.size === initial.size && sameAdoptedTimes(initial, currentPath)) {
        return true
      }
      // Cancellation leaves the full-file reread to the SQL worker.
      if (signal.aborted || currentPath.size < copiedBytes) {
        return false
      }
      return await sourceMatchesSnapshot(currentPath, signal)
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
