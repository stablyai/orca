// Async incremental byte-offset JSONL reader with head/tail anchor verification and racy-stat safety.

import type { Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import {
  classifyReadAgainstCache,
  isStatCleanUnchanged,
  type CachedFileStat
} from './antigravity-racy-stat'
import { openContainedFileInBrain, readBoundedFromHandle } from './antigravity-swarm-contained-io'
import { readExact, splitNonEmptyLines } from './antigravity-swarm-file-io'

const ANCHOR_BYTES = 64
const MAX_BOARD_FILE_BYTES = 32 * 1024 * 1024
const DEFAULT_MAX_CACHED_BOARD_BYTES = 32 * 1024 * 1024
const DEFAULT_MAX_CACHED_BOARDS = 64

type JsonlTailState = {
  size: number
  mtimeMs: number
  ino: number
  dev: number
  stat: CachedFileStat
  readOffset: number
  headAnchor: Buffer
  tailAnchor: Buffer
  remainder: Buffer
  completeLines: string[]
  allLines: string[]
  epoch: number
}

export type JsonlTailResult = {
  lines: string[]
  epoch: number
  mtimeMs: number
  size: number
  ino: number
}

function nextTailAnchor(prev: Buffer, slice: Buffer, completeLen: number): Buffer {
  if (completeLen >= ANCHOR_BYTES) {
    return Buffer.from(slice.subarray(completeLen - ANCHOR_BYTES, completeLen))
  }
  const combined = Buffer.concat([prev, slice.subarray(0, completeLen)])
  return Buffer.from(combined.subarray(Math.max(0, combined.length - ANCHOR_BYTES)))
}

function nextHeadAnchor(prev: Buffer, slice: Buffer, completeLen: number): Buffer {
  if (prev.length >= ANCHOR_BYTES || completeLen <= 0) {
    return prev
  }
  const combined = Buffer.concat([prev, slice.subarray(0, completeLen)])
  return Buffer.from(combined.subarray(0, Math.min(ANCHOR_BYTES, combined.length)))
}

export class IncrementalJsonlReader {
  private readonly cache = new Map<string, JsonlTailState>()
  private readonly maxTotalBytes: number
  private readonly maxEntries: number
  private totalCachedBytes = 0
  private nextEpoch = 1

  constructor(
    maxTotalBytes = DEFAULT_MAX_CACHED_BOARD_BYTES,
    maxEntries = DEFAULT_MAX_CACHED_BOARDS
  ) {
    this.maxTotalBytes = Math.max(1, maxTotalBytes)
    this.maxEntries = Math.max(1, maxEntries)
  }

  getCachedEntryCount(): number {
    return this.cache.size
  }

  getCachedBytes(): number {
    return this.totalCachedBytes
  }

  private deleteEntry(filePath: string): void {
    const existing = this.cache.get(filePath)
    if (existing) {
      this.totalCachedBytes = Math.max(0, this.totalCachedBytes - existing.size)
      this.cache.delete(filePath)
    }
  }

  private setEntry(filePath: string, next: JsonlTailState): void {
    this.deleteEntry(filePath)
    this.cache.set(filePath, next)
    this.totalCachedBytes += next.size
    while (
      this.cache.size > 1 &&
      (this.cache.size > this.maxEntries || this.totalCachedBytes > this.maxTotalBytes)
    ) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined || oldest === filePath) {
        break
      }
      this.deleteEntry(oldest)
    }
  }

  async read(
    brainDir: string,
    filePath: string,
    maxBytes = MAX_BOARD_FILE_BYTES
  ): Promise<JsonlTailResult> {
    const statStartedAt = Date.now()
    const opened = await openContainedFileInBrain(brainDir, filePath)
    if (!opened.ok) {
      if (opened.error !== 'error') {
        this.deleteEntry(filePath)
      }
      return { lines: [], epoch: 0, mtimeMs: 0, size: -1, ino: 0 }
    }
    try {
      const st = opened.stat
      if (!st.isFile() || st.size > maxBytes) {
        this.deleteEntry(filePath)
        return { lines: [], epoch: 0, mtimeMs: st.mtimeMs, size: -1, ino: st.ino }
      }
      const hit = this.cache.get(filePath)
      if (hit && hit.ino === st.ino && hit.dev === st.dev && isStatCleanUnchanged(st, hit.stat)) {
        this.cache.delete(filePath)
        this.cache.set(filePath, hit)
        return {
          lines: hit.allLines,
          epoch: hit.epoch,
          mtimeMs: hit.mtimeMs,
          size: hit.size,
          ino: hit.ino
        }
      }
      if (
        hit &&
        hit.readOffset > 0 &&
        st.ino === hit.ino &&
        st.dev === hit.dev &&
        st.size >= hit.size
      ) {
        const appended = await this.tryReadAppended(filePath, opened.handle, st, hit, statStartedAt)
        if (appended) {
          return appended
        }
      }
      return await this.readFull(filePath, opened.handle, st, maxBytes, statStartedAt)
    } finally {
      await opened.handle.close().catch(() => {})
    }
  }

  private async tryReadAppended(
    filePath: string,
    handle: FileHandle,
    st: Stats,
    hit: JsonlTailState,
    statStartedAt: number
  ): Promise<JsonlTailResult | null> {
    try {
      if (
        st.ino !== hit.ino ||
        st.dev !== hit.dev ||
        st.size < hit.size ||
        hit.readOffset > st.size
      ) {
        return null
      }
      if (hit.headAnchor.length > 0) {
        const head = await readExact(handle, hit.headAnchor.length, 0)
        if (!head || !head.equals(hit.headAnchor)) {
          return null
        }
      }
      if (hit.tailAnchor.length > 0) {
        const tail = await readExact(
          handle,
          hit.tailAnchor.length,
          hit.readOffset - hit.tailAnchor.length
        )
        if (!tail || !tail.equals(hit.tailAnchor)) {
          return null
        }
      }
      const slice = await readExact(handle, st.size - hit.readOffset, hit.readOffset)
      if (!slice) {
        return null
      }
      if (
        hit.remainder.length > 0 &&
        (slice.length < hit.remainder.length ||
          !slice.subarray(0, hit.remainder.length).equals(hit.remainder))
      ) {
        return null
      }
      const lastNl = slice.lastIndexOf(0x0a)
      let readOffset = hit.readOffset
      let tailAnchor = hit.tailAnchor
      let headAnchor = hit.headAnchor
      let completeLines = hit.completeLines
      if (lastNl !== -1) {
        const completeLen = lastNl + 1
        const added = splitNonEmptyLines(slice.subarray(0, completeLen))
        if (added.length > 0) {
          completeLines = completeLines.concat(added)
        }
        readOffset = hit.readOffset + completeLen
        tailAnchor = nextTailAnchor(hit.tailAnchor, slice, completeLen)
        headAnchor = nextHeadAnchor(hit.headAnchor, slice, completeLen)
      }
      const remBuf = Buffer.from(slice.subarray(lastNl + 1))
      const remText = remBuf.toString('utf8')
      const allLines = remText.trim().length > 0 ? completeLines.concat([remText]) : completeLines
      const hadTrailing = hit.allLines.length > hit.completeLines.length
      const epoch = !hadTrailing ? hit.epoch : this.nextEpoch++
      const check = classifyReadAgainstCache(
        { mtimeMs: st.mtimeMs, size: st.size },
        hit.stat,
        `${readOffset}:${remText}`,
        statStartedAt
      )
      const next: JsonlTailState = {
        size: st.size,
        mtimeMs: st.mtimeMs,
        ino: st.ino,
        dev: st.dev,
        stat: check.stat ?? { mtimeMs: st.mtimeMs, size: st.size },
        readOffset,
        headAnchor,
        tailAnchor,
        remainder: remBuf,
        completeLines,
        allLines,
        epoch
      }
      this.setEntry(filePath, next)
      return {
        lines: next.allLines,
        epoch: next.epoch,
        mtimeMs: next.mtimeMs,
        size: next.size,
        ino: next.ino
      }
    } catch {
      return null
    }
  }

  private async readFull(
    filePath: string,
    handle: FileHandle,
    st: Stats,
    maxBytes: number,
    statStartedAt: number
  ): Promise<JsonlTailResult> {
    const read = await readBoundedFromHandle(handle, st, maxBytes)
    if (read.kind !== 'ok') {
      this.deleteEntry(filePath)
      return { lines: [], epoch: 0, mtimeMs: 0, size: -1, ino: 0 }
    }
    const buf = read.buffer
    const lastNl = buf.lastIndexOf(0x0a)
    const readOffset = lastNl !== -1 ? lastNl + 1 : 0
    const completeLines = lastNl !== -1 ? splitNonEmptyLines(buf.subarray(0, readOffset)) : []
    const remBuf = Buffer.from(buf.subarray(readOffset))
    const remText = remBuf.toString('utf8')
    const allLines = remText.trim().length > 0 ? completeLines.concat([remText]) : completeLines
    const check = classifyReadAgainstCache(
      { mtimeMs: read.mtimeMs, size: read.size },
      undefined,
      buf.subarray(Math.max(0, buf.length - 256)).toString('utf8'),
      statStartedAt
    )
    const next: JsonlTailState = {
      size: read.size,
      mtimeMs: read.mtimeMs,
      ino: read.ino,
      dev: read.dev,
      stat: check.stat ?? { mtimeMs: read.mtimeMs, size: read.size },
      readOffset,
      headAnchor: Buffer.from(buf.subarray(0, Math.min(ANCHOR_BYTES, readOffset))),
      tailAnchor: Buffer.from(buf.subarray(Math.max(0, readOffset - ANCHOR_BYTES), readOffset)),
      remainder: remBuf,
      completeLines,
      allLines,
      epoch: this.nextEpoch++
    }
    this.setEntry(filePath, next)
    return {
      lines: next.allLines,
      epoch: next.epoch,
      mtimeMs: next.mtimeMs,
      size: next.size,
      ino: next.ino
    }
  }
}
