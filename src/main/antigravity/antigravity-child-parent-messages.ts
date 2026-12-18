// Observe Antigravity's .system_generated/messages/*.json inbox so subagent replies, errors, idle,
// and stop notices settle children immediately even when the parent cannot start a turn.

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { DIFF_STAMP_RACY_WRITE_MARGIN_MS } from '../git/source-control/input-stamps/worktree-diff-stamp'
import {
  antigravityMessagesDirPath,
  antigravityTranscriptPath,
  isMissingFsError,
  isSafeAntigravityConversationId,
  type FileTail
} from './antigravity-brain-paths'
import type {
  DirectiveApplyContext,
  ParentDirectiveQueue
} from './antigravity-child-directive-handler'
import {
  clearParentMessageDedupe,
  consumeOrRecordMessageDedupe,
  createParentMessageDedupe,
  hasOppositeSourceDedupeCredit,
  messageDirectiveDedupeKey,
  parseIsoTimestampMs,
  type ParentMessageDedupe
} from './antigravity-child-message-dedupe'
import {
  parseAntigravityMessageDirective,
  type ParentTranscriptDirective
} from './antigravity-child-parent-directives'
import type { AntigravityChildRoster } from './antigravity-child-roster'
import {
  clearSettledStopAllInboxFences,
  hasStopAllInboxFences,
  type ParentStopAllWatermark
} from './antigravity-child-state'
import { readBoundedUtf8 } from './antigravity-subagent-metadata'
import { readParentTranscriptWatermark } from './antigravity-swarm-kill-reconciliation'

const MAX_MESSAGE_FILE_BYTES = 2 * 1024 * 1024
const MAX_MESSAGE_FILES_PER_TICK = 32
const MAX_MESSAGE_FILE_RETRIES = 3
type ReadParentMessagesResult = {
  directives: ParentTranscriptDirective[]
  scanned: boolean
  pendingFiles: ReadonlySet<string>
}

const EMPTY_FILES: ReadonlySet<string> = new Set()
const UNSCANNED_RESULT: ReadParentMessagesResult = {
  directives: [],
  scanned: false,
  pendingFiles: EMPTY_FILES
}
const EMPTY_SCANNED_RESULT: ReadParentMessagesResult = {
  directives: [],
  scanned: true,
  pendingFiles: EMPTY_FILES
}

const parentMessageFileSchema = lazyZodSchema(() =>
  z.looseObject({
    sender: z.string().optional(),
    timestamp: z.string().optional(),
    content: z.string().optional()
  })
)

export type ParentMessagesState = {
  seenFiles: Set<string>
  retryCounts: Map<string, number>
  dirMtimeMs: number | null
  dedupe: ParentMessageDedupe
}

export const createParentMessagesState = (): ParentMessagesState => ({
  seenFiles: new Set(),
  retryCounts: new Map(),
  dirMtimeMs: null,
  dedupe: createParentMessageDedupe()
})

export const ensureParentMessagesState = (queue: ParentDirectiveQueue): ParentMessagesState =>
  (queue.messages ??= createParentMessagesState())

export const hasPendingParentDirectiveWork = (queue: ParentDirectiveQueue): boolean =>
  queue.index < queue.items.length || (queue.messages?.retryCounts.size ?? 0) > 0

export function resetParentDirectiveQueue(queue: ParentDirectiveQueue): void {
  queue.items = []
  queue.index = 0
  queue.endOffset = undefined
  if (queue.messages) {
    queue.messages.seenFiles.clear()
    queue.messages.retryCounts.clear()
    queue.messages.dirMtimeMs = null
    clearParentMessageDedupe(queue.messages.dedupe)
  }
}

const isCandidateMessageFile = (name: string): boolean =>
  name.endsWith('.json') && name !== 'read.json'

const retireFile = (state: ParentMessagesState, name: string): void => {
  state.retryCounts.delete(name)
  state.seenFiles.add(name)
}

export async function seedAntigravityParentMessages(
  brainDir: string,
  rootSessionId: string,
  state: ParentMessagesState
): Promise<void> {
  if (!isSafeAntigravityConversationId(rootSessionId)) {
    return
  }
  try {
    for (const name of await readdir(antigravityMessagesDirPath(brainDir, rootSessionId))) {
      if (isCandidateMessageFile(name)) {
        state.seenFiles.add(name)
      }
    }
  } catch {
    // Directory may not exist yet at attach time.
  }
}

export async function readParentStopAllWatermark(
  ctx: Pick<DirectiveApplyContext, 'brainDir' | 'providerSessionId'>,
  tail: FileTail,
  queue: ParentDirectiveQueue
): Promise<ParentStopAllWatermark | null> {
  const transcriptPath = antigravityTranscriptPath(ctx.brainDir, ctx.providerSessionId)
  const offset = await readParentTranscriptWatermark(transcriptPath, tail)
  if (offset === null) {
    return null
  }
  if (!isSafeAntigravityConversationId(ctx.providerSessionId)) {
    return { offset }
  }
  const seenFiles = queue.messages?.seenFiles
  try {
    const entries = await readdir(antigravityMessagesDirPath(ctx.brainDir, ctx.providerSessionId))
    const unseen = entries.filter((name) => isCandidateMessageFile(name) && !seenFiles?.has(name))
    return unseen.length > 0 ? { offset, inboxFiles: new Set(unseen) } : { offset }
  } catch (error) {
    return isMissingFsError(error) ? { offset } : null
  }
}

function recordRetryOrRetire(state: ParentMessagesState, name: string): boolean {
  const next = (state.retryCounts.get(name) ?? 0) + 1
  if (next < MAX_MESSAGE_FILE_RETRIES) {
    state.retryCounts.set(name, next)
    return true
  }
  retireFile(state, name)
  return false
}

const targetedChildId = (directive: ParentTranscriptDirective): string | undefined =>
  directive.kind === 'failed' || directive.kind === 'idle' || directive.kind === 'child-message'
    ? directive.id
    : undefined

export async function readNewAntigravityParentMessages(
  brainDir: string,
  rootSessionId: string,
  roster: AntigravityChildRoster,
  state: ParentMessagesState,
  isDisposed: () => boolean
): Promise<ReadParentMessagesResult> {
  if (!isSafeAntigravityConversationId(rootSessionId)) {
    return UNSCANNED_RESULT
  }
  const dir = antigravityMessagesDirPath(brainDir, rootSessionId)
  const statStartedAt = Date.now()
  let st
  try {
    st = await stat(dir)
  } catch (error) {
    if (isMissingFsError(error)) {
      state.dirMtimeMs = null
      state.retryCounts.clear()
      return EMPTY_SCANNED_RESULT
    }
    return UNSCANNED_RESULT
  }
  if (!st.isDirectory()) {
    state.dirMtimeMs = null
    state.retryCounts.clear()
    return EMPTY_SCANNED_RESULT
  }
  const racy = st.mtimeMs >= statStartedAt - DIFF_STAMP_RACY_WRITE_MARGIN_MS
  if (
    !racy &&
    state.dirMtimeMs === st.mtimeMs &&
    state.retryCounts.size === 0 &&
    !hasStopAllInboxFences(roster.values())
  ) {
    return UNSCANNED_RESULT
  }
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return UNSCANNED_RESULT
  }
  if (isDisposed()) {
    return UNSCANNED_RESULT
  }
  const unseen = entries.filter(
    (name) => isCandidateMessageFile(name) && !state.seenFiles.has(name)
  )
  if (unseen.length === 0) {
    state.retryCounts.clear()
    state.dirMtimeMs = racy ? null : st.mtimeMs
    return EMPTY_SCANNED_RESULT
  }

  const batch = unseen.slice(0, MAX_MESSAGE_FILES_PER_TICK)
  const overflow = unseen.slice(MAX_MESSAGE_FILES_PER_TICK)
  let deferredAny = overflow.length > 0
  const collected: { timestampMs: number; name: string; directive: ParentTranscriptDirective }[] =
    []

  for (const name of batch) {
    const read = await readBoundedUtf8(join(dir, name), MAX_MESSAGE_FILE_BYTES)
    if (isDisposed()) {
      return UNSCANNED_RESULT
    }
    if (read.kind !== 'ok') {
      if (read.kind === 'missing') {
        state.retryCounts.delete(name)
      } else if (read.kind === 'error') {
        deferredAny = recordRetryOrRetire(state, name) || deferredAny
      } else {
        retireFile(state, name)
      }
      continue
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(read.text)
    } catch {
      deferredAny = recordRetryOrRetire(state, name) || deferredAny
      continue
    }
    const parsed = parentMessageFileSchema.safeParse(parsedJson)
    if (!parsed.success) {
      retireFile(state, name)
      continue
    }
    const parsedTime = parseIsoTimestampMs(parsed.data.timestamp)
    const directive = parseAntigravityMessageDirective({
      sender: parsed.data.sender,
      body: parsed.data.content ?? '',
      inboxFile: name,
      timestampMs: parsedTime,
      requireExplicitSender: true
    })
    if (!directive) {
      retireFile(state, name)
      continue
    }
    const key = messageDirectiveDedupeKey(parsed.data.timestamp, parsed.data.sender, directive)
    const childId = targetedChildId(directive)
    if (childId && !roster.has(childId)) {
      if (hasOppositeSourceDedupeCredit(state.dedupe, 'messages', key)) {
        retireFile(state, name)
        consumeOrRecordMessageDedupe(state.dedupe, 'messages', key)
      } else if (recordRetryOrRetire(state, name)) {
        deferredAny = true
      }
      continue
    }
    retireFile(state, name)
    if (consumeOrRecordMessageDedupe(state.dedupe, 'messages', key)) {
      collected.push({ timestampMs: parsedTime ?? Number.MAX_SAFE_INTEGER, name, directive })
    }
  }

  state.dirMtimeMs = racy || deferredAny || state.retryCounts.size > 0 ? null : st.mtimeMs
  collected.sort((a, b) => a.timestampMs - b.timestampMs || a.name.localeCompare(b.name))
  const pendingFiles =
    overflow.length > 0 || state.retryCounts.size > 0
      ? new Set([...overflow, ...state.retryCounts.keys()])
      : EMPTY_FILES
  return { directives: collected.map((item) => item.directive), scanned: true, pendingFiles }
}

export async function pollAntigravityParentMessages(
  ctx: DirectiveApplyContext,
  queue: ParentDirectiveQueue,
  drainPending: (ctx: DirectiveApplyContext, queue: ParentDirectiveQueue) => Promise<void>
): Promise<void> {
  await drainPending(ctx, queue)
  if (ctx.isDisposed() || ctx.isPaused()) {
    return
  }
  const result = await readNewAntigravityParentMessages(
    ctx.brainDir,
    ctx.providerSessionId,
    ctx.roster,
    ensureParentMessagesState(queue),
    ctx.isDisposed
  )
  if (ctx.isDisposed()) {
    return
  }
  if (result.directives.length > 0) {
    queue.items = result.directives
    queue.index = 0
    queue.endOffset = undefined
    await drainPending(ctx, queue)
  }
  if (result.scanned && !ctx.isDisposed() && !ctx.isPaused() && queue.index >= queue.items.length) {
    clearSettledStopAllInboxFences(ctx.roster.values(), result.pendingFiles)
  }
}
