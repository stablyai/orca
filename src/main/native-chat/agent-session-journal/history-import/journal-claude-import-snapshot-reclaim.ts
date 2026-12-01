import {
  lstat,
  open,
  opendir,
  readdir,
  readFile,
  rm,
  rmdir,
  stat,
  writeFile,
  type FileHandle
} from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { join } from 'node:path'
import { relativePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import { sameAdoptedInode, sameAdoptedTimes } from './journal-adopted-source-witness'

export const SNAPSHOT_META_FILE = 'meta.json'
const READ_BYTES = 256 * 1024
const SNAPSHOT_NAME = /^import-(?:[A-Za-z0-9]{6}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/

export type SnapshotMeta = {
  version: 1
  sourcePath: string
  snapshotRelPath: string
  mismatchSize?: string
  mismatchMtimeNs?: string
}

export function createClaudeImportSnapshotReclaimer(directory: string, signal: AbortSignal) {
  const startupTime = Date.now()
  const pending = new Set<string | undefined>()
  let running: Promise<void> | undefined

  function enqueue(snapshotName?: string): void {
    if (!signal.aborted) {
      pending.add(snapshotName)
      running ??= Promise.resolve().then(drain)
    }
  }

  async function drain(): Promise<void> {
    try {
      for (const name of pending) {
        if (signal.aborted) {
          return
        }
        if (name === undefined) {
          await reclaimClaudeImportSnapshots(directory, startupTime, signal).catch(() => {})
        } else {
          const root = join(directory, name)
          const info = await lstat(root).catch(() => undefined)
          if (info?.isDirectory()) {
            await reclaimSnapshotRoot(root, signal).catch(() => {})
          }
        }
        pending.delete(name)
      }
    } finally {
      pending.clear()
      running = undefined
    }
  }

  return {
    scheduleAll: () => enqueue(),
    // Live requests name roots retired by exited import children.
    schedule(snapshotName: string) {
      if (SNAPSHOT_NAME.test(snapshotName)) {
        enqueue(snapshotName)
      }
    },
    whenIdle: () => running ?? Promise.resolve()
  }
}

export async function reclaimClaudeImportSnapshots(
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
      if (job.isDirectory() && SNAPSHOT_NAME.test(job.name)) {
        const rootPath = join(directory, job.name)
        const info = await lstat(rootPath).catch(() => undefined)
        const createdAt = info ? (info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs) : 0
        // A live capture can create its root after the writer is ready.
        if (info?.isDirectory() && createdAt > 0 && createdAt < startupTime) {
          await reclaimSnapshotRoot(rootPath, signal)
        }
      }
    }
  } finally {
    await jobs.close()
  }
}

async function reclaimSnapshotRoot(rootPath: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return
  }
  const metaPath = join(rootPath, SNAPSHOT_META_FILE)
  const meta = await readSnapshotMeta(metaPath)
  if (meta) {
    const snapshotPath = join(rootPath, meta.snapshotRelPath)
    if (relativePathInsideRoot(rootPath, snapshotPath)) {
      const snapInfo = await lstat(snapshotPath).catch(() => undefined)
      if (!snapInfo) {
        await rm(metaPath, { force: true }).catch(() => {})
      } else if (snapInfo.isFile()) {
        const covered =
          snapInfo.size === 0 ||
          (await filePrefixMatchesSnapshot(meta, metaPath, snapshotPath, snapInfo.size, signal))
        if (covered && !signal.aborted) {
          await rm(snapshotPath, { force: true }).catch(() => {})
          await rm(metaPath, { force: true }).catch(() => {})
        }
      }
    }
  }
  await removeEmptySnapshotTree(rootPath, signal)
}

async function readSnapshotMeta(metaPath: string): Promise<SnapshotMeta | undefined> {
  try {
    const raw: unknown = JSON.parse(await readFile(metaPath, 'utf8'))
    if (
      typeof raw === 'object' &&
      raw !== null &&
      'version' in raw &&
      raw.version === 1 &&
      'sourcePath' in raw &&
      typeof raw.sourcePath === 'string' &&
      'snapshotRelPath' in raw &&
      typeof raw.snapshotRelPath === 'string'
    ) {
      return {
        version: 1,
        sourcePath: raw.sourcePath,
        snapshotRelPath: raw.snapshotRelPath,
        ...('mismatchSize' in raw && typeof raw.mismatchSize === 'string'
          ? { mismatchSize: raw.mismatchSize }
          : {}),
        ...('mismatchMtimeNs' in raw && typeof raw.mismatchMtimeNs === 'string'
          ? { mismatchMtimeNs: raw.mismatchMtimeNs }
          : {})
      }
    }
  } catch {
    // Missing or unreadable metadata: never delete nonempty files without proved source coverage.
  }
  return undefined
}

async function filePrefixMatchesSnapshot(
  meta: SnapshotMeta,
  metaPath: string,
  snapshotPath: string,
  snapshotBytes: number,
  signal: AbortSignal
): Promise<boolean> {
  let sourceHandle: FileHandle | undefined
  let snapHandle: FileHandle | undefined
  try {
    sourceHandle = await open(meta.sourcePath, 'r')
    const sourceInfo = await sourceHandle.stat({ bigint: true })
    if (!sourceInfo.isFile() || sourceInfo.size < BigInt(snapshotBytes)) {
      return false
    }
    const sizeKey = sourceInfo.size.toString()
    const mtimeKey = sourceInfo.mtimeNs.toString()
    if (meta.mismatchSize === sizeKey && meta.mismatchMtimeNs === mtimeKey) {
      return false
    }
    snapHandle = await open(snapshotPath, 'r')
    const matched = await handlesMatchPrefix(
      sourceHandle,
      snapHandle,
      BigInt(snapshotBytes),
      signal
    )
    if (!matched) {
      if (!signal.aborted) {
        await writeFile(
          metaPath,
          JSON.stringify({
            ...meta,
            mismatchSize: sizeKey,
            mismatchMtimeNs: mtimeKey
          } satisfies SnapshotMeta),
          { mode: 0o600 }
        ).catch(() => {})
      }
      return false
    }
    return await snapshotSourceUnchanged(meta.sourcePath, sourceInfo)
  } catch {
    return false
  } finally {
    await snapHandle?.close().catch(() => {})
    await sourceHandle?.close().catch(() => {})
  }
}

export async function snapshotSourceUnchanged(path: string, before: BigIntStats): Promise<boolean> {
  const after = await stat(path, { bigint: true }).catch(() => undefined)
  return (
    after !== undefined &&
    after.isFile() &&
    sameAdoptedInode(after, before) &&
    after.size === before.size &&
    sameAdoptedTimes(after, before)
  )
}

export async function handlesMatchPrefix(
  sourceHandle: FileHandle,
  snapHandle: FileHandle,
  length: bigint,
  signal?: AbortSignal
): Promise<boolean> {
  const srcBuf = Buffer.allocUnsafe(READ_BYTES)
  const snapBuf = Buffer.allocUnsafe(READ_BYTES)
  let position = 0n
  while (position < length) {
    if (signal?.aborted) {
      return false
    }
    const left = length - position
    const want = left > READ_BYTES ? READ_BYTES : Number(left)
    const [srcRead, snapRead] = await Promise.all([
      sourceHandle.read({ buffer: srcBuf, offset: 0, length: want, position }),
      snapHandle.read({ buffer: snapBuf, offset: 0, length: want, position })
    ])
    if (srcRead.bytesRead !== want || snapRead.bytesRead !== want) {
      return false
    }
    if (Buffer.compare(srcBuf.subarray(0, want), snapBuf.subarray(0, want)) !== 0) {
      return false
    }
    position += BigInt(want)
  }
  return true
}

export async function removeEmptySnapshotTree(
  directory: string,
  signal?: AbortSignal
): Promise<void> {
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
