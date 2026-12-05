import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type BigIntStats
} from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { Readable } from 'node:stream'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { settleCodexSessionMeta } from '../cleanup/codex-rollout-history-base-header'
import {
  readZstdTranscriptSlice,
  zstdTranscriptStream
} from '../../../native-chat/transcript-streaming/transcript-zstd-decompression'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { openDirectorySync } from '../../../../shared/open-directory'
import { foldName } from '../../../workspaces/cleanup/chat-history/deleted-workspace-folders'
import { WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import type { CodexHistoryPreviewRequest } from './codex-history-disk-usage-worker-protocol'

const METADATA_BYTES = 4096
const DEFAULT_SLICE_MS = 20
const DEFAULT_SLICE_REST_MS = 10
const DEFAULT_CHUNK_REST_MS = 50
export const CANCELLED = Symbol('preview cancelled')
export const CHANGED = Symbol('preview inventory changed')

export type CodexHistoryPreviewPacing = {
  sliceMs?: number
  sliceRestMs?: number
  chunkRestMs?: number
  onChunkYield?: () => void
}

export const version = (stat: BigIntStats): string =>
  [stat.dev, stat.ino, stat.size, stat.nlink, stat.mtimeNs, stat.ctimeNs].join(':')

async function sleepUnlessCancelled(
  cancelled: Int32Array<SharedArrayBuffer>,
  ms: number
): Promise<void> {
  if (Atomics.load(cancelled, 0)) {
    throw CANCELLED
  }
  if (ms <= 0) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  } else {
    const wait = Atomics.waitAsync(cancelled, 0, 0, ms)
    if (wait.async) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          wait.value,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, ms)
          })
        ])
      } finally {
        clearTimeout(timer)
      }
    }
  }
  if (Atomics.load(cancelled, 0)) {
    throw CANCELLED
  }
}

/** All blocking probes run in the worker and consult cancellation immediately before issuing I/O. */
export function createCodexHistoryPreviewReader(
  request: CodexHistoryPreviewRequest,
  now: number,
  pacing: CodexHistoryPreviewPacing = {}
) {
  const sliceMs = pacing.sliceMs ?? DEFAULT_SLICE_MS
  const sliceRestMs = pacing.sliceRestMs ?? DEFAULT_SLICE_REST_MS
  const chunkRestMs = pacing.chunkRestMs ?? DEFAULT_CHUNK_REST_MS
  let chunkDeadline = now + request.budget.timeMs
  let sliceStart = now
  let chunkEntries = 0
  const checkpoint = (): void => {
    if (Atomics.load(request.cancelled, 0)) {
      throw CANCELLED
    }
  }
  const chunkExpired = (): boolean => Date.now() >= chunkDeadline
  const yieldChunk = async (): Promise<void> => {
    checkpoint()
    chunkEntries = 0
    pacing.onChunkYield?.()
    await sleepUnlessCancelled(request.cancelled, chunkRestMs)
    sliceStart = Date.now()
    chunkDeadline = sliceStart + request.budget.timeMs
  }
  const maybeYieldSlice = async (): Promise<void> => {
    checkpoint()
    if (Date.now() - sliceStart >= sliceMs) {
      await sleepUnlessCancelled(request.cancelled, sliceRestMs)
      sliceStart = Date.now()
    }
  }
  const stepChunkWork = async (): Promise<void> => {
    await (chunkEntries >= request.budget.maxEntries || chunkExpired()
      ? yieldChunk()
      : maybeYieldSlice())
    chunkEntries++
  }
  const probe = <T>(operation: () => T): T => {
    checkpoint()
    return operation()
  }
  const optional = <T>(operation: () => T): T | null => {
    try {
      return probe(operation)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    }
  }
  async function* directory(path: string) {
    await maybeYieldSlice()
    const handle = probe(() => openDirectorySync(path))
    try {
      for (;;) {
        await (chunkEntries >= request.budget.maxEntries || chunkExpired()
          ? yieldChunk()
          : maybeYieldSlice())
        const entry = probe(() => handle.readSync())
        if (!entry) {
          return
        }
        chunkEntries++
        yield entry
      }
    } finally {
      handle.closeSync()
    }
  }
  const aliases = new Map<string, string | null>()
  const directoryVersions = new Map<string, string>()
  const resolve = (path: string): string | null => {
    const real = optional(() => realpathSync(path))
    if (aliases.has(path) && aliases.get(path) !== real) {
      throw CHANGED
    }
    aliases.set(path, real)
    return real
  }
  const rememberDirectory = (path: string): void => {
    const stat = probe(() => lstatSync(path, { bigint: true }))
    if (!stat.isDirectory() || probe(() => realpathSync(path)) !== path) {
      throw CHANGED
    }
    const stamp = version(stat)
    if (directoryVersions.has(path) && directoryVersions.get(path) !== stamp) {
      throw CHANGED
    }
    directoryVersions.set(path, stamp)
  }
  const slab = Buffer.allocUnsafe(METADATA_BYTES)
  const read = (path: string, stat?: BigIntStats, offset = 0): Buffer => {
    const fd = probe(() =>
      openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    )
    try {
      const current = probe(() => fstatSync(fd, { bigint: true }))
      if (!current.isFile() || (stat && version(current) !== version(stat))) {
        throw CHANGED
      }
      const size = Number(current.size)
      const length = Math.min(METADATA_BYTES, size - offset)
      const count = probe(() => readSync(fd, slab, 0, length, offset))
      if (count !== length) {
        throw CHANGED
      }
      return slab.subarray(0, count)
    } finally {
      closeSync(fd)
    }
  }
  const listedNames = new Map<string, Set<string>>()
  const siblingNames = {
    holds: async (parent: string, name: string): Promise<boolean> => {
      let names = listedNames.get(parent)
      if (!names) {
        const real = resolve(parent)
        if (!real) {
          throw CHANGED
        }
        rememberDirectory(real)
        names = new Set<string>()
        for await (const entry of directory(real)) {
          names.add(foldName(entry.name.trim()))
        }
        listedNames.set(parent, names)
      }
      return names.has(name)
    }
  }
  const readWriterLocks = async (homes: ReadonlySet<string>): Promise<ReadonlySet<string>> => {
    const locks = new Set<string>()
    let lockFolders = 0
    for (const home of homes) {
      const path = join(home, WRITER_LOCKS)
      const entry = optional(() => lstatSync(path))
      const folder = resolve(path)
      if (entry && !folder) {
        throw CHANGED
      }
      if (folder && !directoryVersions.has(folder)) {
        rememberDirectory(folder)
        lockFolders++
        for await (const entry of directory(folder)) {
          // UUID lock names have the same spelling on case-insensitive volumes.
          locks.add(entry.name.toLowerCase())
        }
      }
    }
    if (lockFolders === 0) {
      throw CHANGED
    }

    return locks
  }

  return {
    checkpoint,
    chunkExpired,
    yieldChunk,
    maybeYieldSlice,
    stepChunkWork,
    probe,
    optional,
    directory,
    resolve,
    rememberDirectory,
    readMarker: (path: string): string => {
      const marker = read(path)
      return marker.length < METADATA_BYTES ? marker.toString('utf8') : ''
    },
    readHeader: async (path: string, stat: BigIntStats) => {
      const compressed = path.endsWith('.zst')
      const bytes = read(path, stat)
      // Bound both the compressed input and decoded prefix. An incomplete frame cannot prove links.
      const head = compressed
        ? await readZstdTranscriptSlice(
            zstdTranscriptStream(Readable.from([bytes])),
            METADATA_BYTES
          )
        : bytes
      const firstBreak = head.indexOf(10)
      const record =
        firstBreak > 0 && parseJsonObject(head.subarray(0, firstBreak).toString('utf8'))
      const payload = record && record.type === 'session_meta' && asRecord(record.payload)
      const links = payload && settleCodexSessionMeta(payload)
      if (!payload || !links) {
        throw CHANGED
      }
      return { compressed, payload, links }
    },
    readLastCwd: (path: string, stat: BigIntStats): string | null => {
      const offset = Math.max(0, Number(stat.size) - METADATA_BYTES)
      return lastTurnCwd(read(path, stat, offset).toString('utf8'), offset > 0)
    },
    siblingNames,
    readWriterLocks,
    verify: async () => {
      for (const [path, observed] of aliases) {
        await maybeYieldSlice()
        if (optional(() => realpathSync(path)) !== observed) {
          throw CHANGED
        }
      }
      for (const [path, observed] of directoryVersions) {
        await maybeYieldSlice()
        if (version(probe(() => lstatSync(path, { bigint: true }))) !== observed) {
          throw CHANGED
        }
      }
      checkpoint()
    }
  }
}

/** The sweep needs the latest recorded cwd. A bounded tail with no complete location cannot prove it. */
function lastTurnCwd(tail: string, startsMidFile: boolean): string | null {
  const lines = tail.split('\n')
  for (let index = lines.length - 1; index >= (startsMidFile ? 1 : 0); index--) {
    const line = lines[index]
    if (!line.includes('"cwd"')) {
      continue
    }
    const record = parseJsonObject(line)
    if (record?.type !== 'turn_context' && record?.type !== 'session_meta') {
      continue
    }
    const cwd = asRecord(record.payload)?.cwd
    if (typeof cwd === 'string') {
      // AI Vault picks the latest turn location, while unlink also checks later session metadata.
      return record.type === 'turn_context' && isAbsolute(cwd) && extractString(cwd) === cwd
        ? cwd
        : null
    }
  }
  return null
}
