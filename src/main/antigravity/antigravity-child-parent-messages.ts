// Settle Antigravity child sessions from undelivered .system_generated/messages/*.json files.
// Messages marked delivered in read.json are skipped because parent/transcript.jsonl owns them.

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { DIFF_STAMP_RACY_WRITE_MARGIN_MS } from '../git/source-control/input-stamps/worktree-diff-stamp'
import {
  antigravityMessagesDirPath,
  isMissingFsError,
  isSafeAntigravityConversationId,
  seedFileTailAtEnd,
  type FileTail
} from './antigravity-brain-paths'
import type {
  DirectiveApplyContext,
  ParentDirectiveQueue,
  SwarmSyncState
} from './antigravity-child-directive-handler'
import {
  parseAntigravityMessageDirective,
  type ParentTranscriptDirective
} from './antigravity-child-parent-directives'
import {
  addParentMessagesBaseline,
  clearParentMessagesDirCache,
  ensureParentMessagesState,
  isBlockedReadJsonUnchanged,
  isCandidateParentMessageFile,
  READ_JSON_FILENAME,
  readDeliveredMessageIds,
  seedAntigravityParentMessages,
  type ParentMessagesState
} from './antigravity-child-parent-read-state'
import type { AntigravityChildRoster } from './antigravity-child-roster'
import { readBoundedUtf8, readExistingSubagentSnapshots } from './antigravity-subagent-metadata'

const MAX_MESSAGE_FILE_BYTES = 2 * 1024 * 1024
const MAX_MESSAGE_FILES_PER_TICK = 32
const MAX_MESSAGE_FILE_RETRIES = 3

const parentMessageFileSchema = lazyZodSchema(() =>
  z.looseObject({
    sender: z.string().optional(),
    timestamp: z.string().optional(),
    content: z.string().optional()
  })
)

type CollectedDirective = {
  timestampMs: number
  name: string
  directive: ParentTranscriptDirective
}

const retireFile = (state: ParentMessagesState, name: string): void => {
  state.retryCounts.delete(name)
  state.seenFiles.add(name)
}

function recordRetryOrRetire(state: ParentMessagesState, name: string): void {
  const next = (state.retryCounts.get(name) ?? 0) + 1
  if (next < MAX_MESSAGE_FILE_RETRIES) {
    state.retryCounts.set(name, next)
    return
  }
  retireFile(state, name)
}

const targetedChildId = (directive: ParentTranscriptDirective): string | undefined =>
  directive.kind === 'failed' || directive.kind === 'idle' || directive.kind === 'child-message'
    ? directive.id
    : undefined

const parseTimestampMs = (ts?: string): number => {
  const ms = ts ? Date.parse(ts) : Number.NaN
  return Number.isFinite(ms) ? ms : Number.MAX_SAFE_INTEGER
}

async function readUnreadMessageItem(
  dir: string,
  name: string,
  roster: AntigravityChildRoster,
  state: ParentMessagesState,
  shouldAbort: () => boolean
): Promise<CollectedDirective | 'abort' | null> {
  const read = await readBoundedUtf8(join(dir, name), MAX_MESSAGE_FILE_BYTES)
  if (shouldAbort()) {
    return 'abort'
  }
  if (read.kind !== 'ok') {
    if (read.kind === 'missing') {
      state.retryCounts.delete(name)
    } else if (read.kind === 'error') {
      recordRetryOrRetire(state, name)
    } else {
      retireFile(state, name)
    }
    return null
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(read.text)
  } catch {
    recordRetryOrRetire(state, name)
    return null
  }
  const parsed = parentMessageFileSchema.safeParse(parsedJson)
  if (!parsed.success) {
    retireFile(state, name)
    return null
  }
  const directive = parseAntigravityMessageDirective({
    sender: parsed.data.sender,
    timestamp: parsed.data.timestamp,
    body: parsed.data.content ?? '',
    ignoreTranscriptFence: true,
    requireExplicitSender: true
  })
  if (!directive) {
    retireFile(state, name)
    return null
  }
  const childId = targetedChildId(directive)
  if (childId && !roster.has(childId)) {
    recordRetryOrRetire(state, name)
    return null
  }
  return { timestampMs: parseTimestampMs(parsed.data.timestamp), name, directive }
}

export async function readNewAntigravityParentMessages(
  brainDir: string,
  rootSessionId: string,
  roster: AntigravityChildRoster,
  state: ParentMessagesState,
  shouldAbort: () => boolean,
  isUpstreamFresh: () => Promise<boolean>
): Promise<ParentTranscriptDirective[]> {
  if (!isSafeAntigravityConversationId(rootSessionId) || shouldAbort()) {
    return []
  }
  const dir = antigravityMessagesDirPath(brainDir, rootSessionId)
  const statStartedAt = Date.now()
  const st = await stat(dir).catch((error: unknown) => (isMissingFsError(error) ? null : undefined))
  if (st === undefined) {
    return []
  }
  if (st === null || !st.isDirectory()) {
    state.baselineState = 'ready'
    clearParentMessagesDirCache(state)
    return []
  }
  const racy = st.mtimeMs >= statStartedAt - DIFF_STAMP_RACY_WRITE_MARGIN_MS
  const canReuseDirMtime =
    state.baselineState === 'ready' &&
    !racy &&
    state.dirMtimeMs === st.mtimeMs &&
    !state.readJson.retryPending &&
    (state.readJsonBlocked || (state.retryCounts.size === 0 && !state.hasOverflow))
  if (canReuseDirMtime && (await isBlockedReadJsonUnchanged(dir, state.readJson))) {
    return []
  }
  if (shouldAbort()) {
    return []
  }
  const entries = await readdir(dir).catch(() => null)
  if (!entries || shouldAbort()) {
    return []
  }
  if (entries.includes(READ_JSON_FILENAME)) {
    state.readJson.hasObservedFile = true
  }
  if (state.baselineState === 'pending') {
    addParentMessagesBaseline(state, entries)
    state.dirMtimeMs = racy ? null : st.mtimeMs
    return []
  }
  const unseen = entries.filter(
    (name) => isCandidateParentMessageFile(name) && !state.seenFiles.has(name)
  )
  if (unseen.length === 0) {
    state.retryCounts.clear()
    state.hasOverflow = state.readJsonBlocked = state.readJson.retryPending = false
    state.stopAllFreshnessRetries = 0
    state.dirMtimeMs = racy ? null : st.mtimeMs
    return []
  }
  const delivered = await readDeliveredMessageIds(dir, state.readJson)
  if (shouldAbort()) {
    return []
  }
  if (delivered.kind !== 'ok') {
    state.readJsonBlocked = delivered.kind === 'blocked'
    state.dirMtimeMs = delivered.kind === 'retry' || racy ? null : st.mtimeMs
    return []
  }
  state.readJsonBlocked = false
  const unreadUnseen = unseen.filter((name) => {
    if (delivered.ids.has(name.slice(0, -5))) {
      retireFile(state, name)
      return false
    }
    return true
  })
  if (unreadUnseen.length === 0) {
    state.hasOverflow = false
    state.stopAllFreshnessRetries = 0
    state.dirMtimeMs = racy || state.retryCounts.size > 0 ? null : st.mtimeMs
    return []
  }
  const batch = unreadUnseen.slice(0, MAX_MESSAGE_FILES_PER_TICK)
  const overflowCount = unreadUnseen.length - batch.length
  const collected: CollectedDirective[] = []
  const stopAllBatch: CollectedDirective[] = []
  for (const name of batch) {
    const item = await readUnreadMessageItem(dir, name, roster, state, shouldAbort)
    if (item === 'abort') {
      return []
    }
    if (item) {
      ;(item.directive.kind === 'stop-all' ? stopAllBatch : collected).push(item)
    }
  }
  let deferStopAll = overflowCount > 0 && stopAllBatch.length < batch.length
  let stopAllPendingPoll = deferStopAll
  if (!deferStopAll && stopAllBatch.length > 0) {
    const fresh = await isUpstreamFresh()
    if (shouldAbort()) {
      return []
    }
    if (!fresh) {
      deferStopAll = true
      state.stopAllFreshnessRetries += 1
      stopAllPendingPoll = state.stopAllFreshnessRetries < MAX_MESSAGE_FILE_RETRIES
    } else {
      state.stopAllFreshnessRetries = 0
      collected.push(...stopAllBatch)
    }
  } else if (stopAllBatch.length === 0) {
    state.stopAllFreshnessRetries = 0
  }
  if (shouldAbort()) {
    return []
  }
  for (const item of collected) {
    retireFile(state, item.name)
  }
  state.hasOverflow = overflowCount > 0 || stopAllPendingPoll
  state.dirMtimeMs =
    racy || overflowCount > 0 || deferStopAll || state.retryCounts.size > 0 ? null : st.mtimeMs
  collected.sort((a, b) => a.timestampMs - b.timestampMs || a.name.localeCompare(b.name))
  return collected.map((item) => item.directive)
}

export async function pollAntigravityParentMessages(
  ctx: DirectiveApplyContext,
  queue: ParentDirectiveQueue,
  drainPending: (ctx: DirectiveApplyContext, queue: ParentDirectiveQueue) => Promise<void>,
  isUpstreamFresh: () => Promise<boolean>
): Promise<void> {
  await drainPending(ctx, queue)
  if (ctx.isDisposed() || ctx.isPaused()) {
    return
  }
  const abort = (): boolean => ctx.isDisposed() || ctx.isPaused()
  const directives = await readNewAntigravityParentMessages(
    ctx.brainDir,
    ctx.providerSessionId,
    ctx.roster,
    ensureParentMessagesState(queue),
    abort,
    isUpstreamFresh
  )
  if (ctx.isDisposed() || ctx.isPaused() || directives.length === 0) {
    return
  }
  queue.items = directives
  queue.index = 0
  queue.endOffset = undefined
  await drainPending(ctx, queue)
}

export async function seedAntigravityObserverState(
  ctx: DirectiveApplyContext,
  parentTranscriptPath: string,
  parentTail: FileTail,
  parentDirectiveQueue: ParentDirectiveQueue,
  membersPath: string,
  swarmState: SwarmSyncState,
  onHasSwarmFile: () => void
): Promise<void> {
  await seedFileTailAtEnd(parentTranscriptPath, parentTail)
  await seedAntigravityParentMessages(
    ctx.brainDir,
    ctx.providerSessionId,
    ensureParentMessagesState(parentDirectiveQueue)
  )
  const priorSubagents = await readExistingSubagentSnapshots(ctx.brainDir, ctx.providerSessionId)
  if (ctx.isDisposed()) {
    return
  }
  for (const prior of priorSubagents) {
    ctx.roster.seedRetired(prior.id, prior.label, prior.tail)
  }
  const st = await stat(membersPath).catch(() => null)
  if (!ctx.isDisposed() && st?.isFile()) {
    onHasSwarmFile()
  } else {
    swarmState.hasSeenSnapshot = true
  }
}
