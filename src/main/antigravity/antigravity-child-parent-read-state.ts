// Bounded, stat-cached reader for Antigravity's .system_generated/messages/read.json delivery
// index, plus parent inbox state, upstream snapshot freshness, and applied-stop-all tracking.

import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { DIFF_STAMP_RACY_WRITE_MARGIN_MS } from '../git/source-control/input-stamps/worktree-diff-stamp'
import {
  antigravityMessagesDirPath,
  isMissingFsError,
  isSafeAntigravityConversationId,
  type FileTail
} from './antigravity-brain-paths'
import type { ParentDirectiveQueue } from './antigravity-child-directive-handler'
import {
  consumeAppliedStopAllTimestamp,
  recordAppliedStopAllTimestamp
} from './antigravity-child-parent-directives'
import {
  classifyReadAgainstCache,
  isStatCleanUnchanged,
  type CachedFileStat
} from './antigravity-racy-stat'
import { readBoundedUtf8 } from './antigravity-subagent-metadata'

export const READ_JSON_FILENAME = 'read.json'

const MAX_READ_JSON_BYTES = 2 * 1024 * 1024
const MAX_MEMBERS_HASH_BYTES = 256 * 1024
const MAX_READ_JSON_IO_RETRIES = 3
const EMPTY_IDS: ReadonlySet<string> = new Set()

const readJsonSchema = lazyZodSchema(() => z.record(z.string(), z.boolean()))

export type ReadJsonCache = {
  hasObservedFile: boolean
  validStat?: CachedFileStat
  invalidStat?: CachedFileStat
  ids: ReadonlySet<string>
  oversized: boolean
  retryPending: boolean
  ioFailures: number
}

export type ParentMessagesState = {
  baselineState: 'pending' | 'ready'
  seenFiles: Set<string>
  retryCounts: Map<string, number>
  dirMtimeMs: number | null
  hasOverflow: boolean
  readJsonBlocked: boolean
  stopAllFreshnessRetries: number
  readJson: ReadJsonCache
  appliedStopAllTimestamps: Map<string, number>
}

export type DeliveredReadResult =
  | { kind: 'ok'; ids: ReadonlySet<string> }
  | { kind: 'retry' | 'blocked' }

export const createReadJsonCache = (): ReadJsonCache => ({
  hasObservedFile: false,
  ids: EMPTY_IDS,
  oversized: false,
  retryPending: false,
  ioFailures: 0
})

export const createParentMessagesState = (): ParentMessagesState => ({
  baselineState: 'pending',
  seenFiles: new Set(),
  retryCounts: new Map(),
  dirMtimeMs: null,
  hasOverflow: false,
  readJsonBlocked: false,
  stopAllFreshnessRetries: 0,
  readJson: createReadJsonCache(),
  appliedStopAllTimestamps: new Map()
})

export const ensureParentMessagesState = (queue: ParentDirectiveQueue): ParentMessagesState =>
  (queue.messages ??= createParentMessagesState())

export const hasPendingParentDirectiveWork = (queue: ParentDirectiveQueue): boolean => {
  if (queue.index < queue.items.length) {
    return true
  }
  const messages = queue.messages
  if (!messages || messages.readJsonBlocked) {
    return false
  }
  return messages.retryCounts.size > 0 || messages.hasOverflow || messages.readJson.retryPending
}

export function resetReadJsonCache(cache: ReadJsonCache): void {
  Object.assign(cache, createReadJsonCache())
}

export function clearParentMessagesDirCache(state: ParentMessagesState): void {
  state.dirMtimeMs = null
  state.retryCounts.clear()
  state.hasOverflow = state.readJsonBlocked = false
  state.stopAllFreshnessRetries = 0
  resetReadJsonCache(state.readJson)
}

export function resetParentDirectiveQueue(queue: ParentDirectiveQueue): void {
  queue.items = []
  queue.index = 0
  queue.endOffset = undefined
  if (queue.messages) {
    queue.messages.baselineState = 'pending'
    queue.messages.seenFiles.clear()
    queue.messages.appliedStopAllTimestamps.clear()
    clearParentMessagesDirCache(queue.messages)
  }
}

export function recordAppliedUnreadStopAll(queue: ParentDirectiveQueue, timestamp?: string): void {
  if (queue.messages) {
    recordAppliedStopAllTimestamp(queue.messages.appliedStopAllTimestamps, timestamp)
  }
}

export const consumeAppliedUnreadStopAll = (
  queue: ParentDirectiveQueue,
  timestamp?: string
): boolean =>
  queue.messages !== undefined &&
  consumeAppliedStopAllTimestamp(queue.messages.appliedStopAllTimestamps, timestamp)

function recordIoFailure(cache: ReadJsonCache): DeliveredReadResult {
  cache.ioFailures += 1
  cache.retryPending = cache.ioFailures < MAX_READ_JSON_IO_RETRIES
  return { kind: cache.retryPending ? 'retry' : 'blocked' }
}

function recordInvalidReadJson(
  cache: ReadJsonCache,
  st: { mtimeMs: number; size: number },
  text: string,
  statStartedAt: number
): DeliveredReadResult {
  const check = classifyReadAgainstCache(st, cache.invalidStat, text, statStartedAt)
  if (check.stat) {
    cache.invalidStat = check.stat
  }
  cache.retryPending = cache.invalidStat?.contentHash !== undefined
  return { kind: cache.retryPending ? 'retry' : 'blocked' }
}

export async function isBlockedReadJsonUnchanged(
  dir: string,
  cache: ReadJsonCache
): Promise<boolean> {
  if (cache.ioFailures > 0) {
    return false
  }
  const blockedStat = cache.oversized ? cache.validStat : cache.invalidStat
  if (!blockedStat) {
    return true
  }
  try {
    const st = await stat(join(dir, READ_JSON_FILENAME))
    return st.isFile() && isStatCleanUnchanged(st, blockedStat)
  } catch {
    return false
  }
}

export async function readDeliveredMessageIds(
  dir: string,
  cache: ReadJsonCache
): Promise<DeliveredReadResult> {
  const filePath = join(dir, READ_JSON_FILENAME)
  const statStartedAt = Date.now()
  let st
  try {
    st = await stat(filePath)
  } catch (error) {
    if (isMissingFsError(error)) {
      if (cache.hasObservedFile) {
        return recordIoFailure(cache)
      }
      resetReadJsonCache(cache)
      return { kind: 'ok', ids: EMPTY_IDS }
    }
    return recordIoFailure(cache)
  }
  if (!st.isFile()) {
    return recordIoFailure(cache)
  }
  cache.hasObservedFile = true
  if (isStatCleanUnchanged(st, cache.validStat)) {
    cache.retryPending = false
    cache.ioFailures = 0
    return cache.oversized ? { kind: 'blocked' } : { kind: 'ok', ids: cache.ids }
  }
  if (isStatCleanUnchanged(st, cache.invalidStat)) {
    cache.retryPending = false
    cache.ioFailures = 0
    return { kind: 'blocked' }
  }
  const read = await readBoundedUtf8(filePath, MAX_READ_JSON_BYTES)
  if (read.kind === 'oversized') {
    const racy = st.mtimeMs >= statStartedAt - DIFF_STAMP_RACY_WRITE_MARGIN_MS
    cache.validStat = racy ? undefined : { mtimeMs: st.mtimeMs, size: st.size }
    cache.invalidStat = undefined
    cache.oversized = true
    cache.retryPending = racy
    cache.ioFailures = 0
    return { kind: racy ? 'retry' : 'blocked' }
  }
  if (read.kind !== 'ok') {
    // Missing after stat succeeded means mid-replace race; fail closed instead of empty set.
    return recordIoFailure(cache)
  }
  cache.ioFailures = 0
  const validCheck = classifyReadAgainstCache(st, cache.validStat, read.text, statStartedAt)
  if (validCheck.kind === 'unchanged') {
    if (validCheck.stat) {
      cache.validStat = validCheck.stat
    }
    cache.retryPending = false
    return cache.oversized ? { kind: 'blocked' } : { kind: 'ok', ids: cache.ids }
  }
  let raw: unknown
  try {
    raw = JSON.parse(read.text)
  } catch {
    return recordInvalidReadJson(cache, st, read.text, statStartedAt)
  }
  const parsed = readJsonSchema.safeParse(raw)
  if (!parsed.success) {
    return recordInvalidReadJson(cache, st, read.text, statStartedAt)
  }
  const ids = new Set<string>()
  for (const [id, delivered] of Object.entries(parsed.data)) {
    if (delivered) {
      ids.add(id)
    }
  }
  cache.validStat = validCheck.stat
  cache.invalidStat = undefined
  cache.ids = ids
  cache.oversized = cache.retryPending = false
  return { kind: 'ok', ids }
}

async function isFileStatUnchanged(
  filePath: string,
  expected: { mtimeMs: number; size: number; contentHash?: string }
): Promise<boolean> {
  try {
    const st = await stat(filePath)
    if (!st.isFile() || st.size !== expected.size || st.mtimeMs !== expected.mtimeMs) {
      return false
    }
    if (expected.contentHash === undefined) {
      return true
    }
    const read = await readBoundedUtf8(filePath, MAX_MEMBERS_HASH_BYTES)
    return (
      read.kind === 'ok' &&
      createHash('sha256').update(read.text).digest('base64') === expected.contentHash
    )
  } catch (error) {
    return isMissingFsError(error) && expected.size === 0 && expected.mtimeMs === 0
  }
}

export async function isUpstreamSnapshotFresh(
  parentTranscriptPath: string,
  parentTail: FileTail,
  membersPath: string,
  membersStat: CachedFileStat
): Promise<boolean> {
  if (parentTail.remainder.length > 0 || parentTail.offset < parentTail.size) {
    return false
  }
  const [transcriptFresh, membersFresh] = await Promise.all([
    isFileStatUnchanged(parentTranscriptPath, parentTail),
    isFileStatUnchanged(membersPath, membersStat)
  ])
  return transcriptFresh && membersFresh
}

export const isCandidateParentMessageFile = (name: string): boolean =>
  name.endsWith('.json') && name !== READ_JSON_FILENAME

export function addParentMessagesBaseline(
  state: ParentMessagesState,
  entries: readonly string[]
): void {
  for (const name of entries) {
    if (name === READ_JSON_FILENAME) {
      state.readJson.hasObservedFile = true
    } else if (isCandidateParentMessageFile(name)) {
      state.seenFiles.add(name)
    }
  }
  state.baselineState = 'ready'
}

export async function seedAntigravityParentMessages(
  brainDir: string,
  rootSessionId: string,
  state: ParentMessagesState
): Promise<void> {
  if (!isSafeAntigravityConversationId(rootSessionId)) {
    state.baselineState = 'ready'
    return
  }
  try {
    addParentMessagesBaseline(
      state,
      await readdir(antigravityMessagesDirPath(brainDir, rootSessionId))
    )
  } catch (error) {
    if (isMissingFsError(error)) {
      state.baselineState = 'ready'
    }
  }
}
