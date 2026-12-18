// Observe Antigravity's .system_generated/messages/*.json inbox so subagent replies, errors, idle,
// and stop notices settle children immediately even when the parent cannot start a turn.

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { DIFF_STAMP_RACY_WRITE_MARGIN_MS } from '../git/source-control/input-stamps/worktree-diff-stamp'
import {
  antigravityMessagesDirPath,
  isMissingFsError,
  isSafeAntigravityConversationId
} from './antigravity-brain-paths'
import type {
  DirectiveApplyContext,
  ParentDirectiveQueue
} from './antigravity-child-directive-handler'
import {
  consumeOrRecordMessageDedupe,
  hasOppositeSourceDedupeCredit,
  messageDirectiveDedupeKey,
  parseAntigravityMessageDirective,
  type ParentMessageDedupe,
  type ParentTranscriptDirective
} from './antigravity-child-parent-directives'
import type { AntigravityChildRoster } from './antigravity-child-roster'
import { readBoundedUtf8 } from './antigravity-subagent-metadata'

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

export type ParentMessagesState = {
  seenFiles: Set<string>
  retryCounts: Map<string, number>
  dirMtimeMs: number | null
  dedupe: ParentMessageDedupe
}

export function createParentMessagesState(): ParentMessagesState {
  return {
    seenFiles: new Set(),
    retryCounts: new Map(),
    dirMtimeMs: null,
    dedupe: new Map()
  }
}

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
    queue.messages.dedupe.clear()
  }
}

const isCandidateMessageFile = (name: string): boolean =>
  name.endsWith('.json') && name !== 'read.json'

export async function seedAntigravityParentMessages(
  brainDir: string,
  rootSessionId: string,
  state: ParentMessagesState
): Promise<void> {
  if (!isSafeAntigravityConversationId(rootSessionId)) {
    return
  }
  const dir = antigravityMessagesDirPath(brainDir, rootSessionId)
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return
  }
  for (const name of entries) {
    if (isCandidateMessageFile(name)) {
      state.seenFiles.add(name)
    }
  }
}

function recordRetryOrRetire(state: ParentMessagesState, name: string): boolean {
  const next = (state.retryCounts.get(name) ?? 0) + 1
  if (next < MAX_MESSAGE_FILE_RETRIES) {
    state.retryCounts.set(name, next)
    return true
  }
  state.retryCounts.delete(name)
  state.seenFiles.add(name)
  return false
}

function targetedChildId(directive: ParentTranscriptDirective): string | undefined {
  if (
    directive.kind === 'failed' ||
    directive.kind === 'idle' ||
    directive.kind === 'child-message'
  ) {
    return directive.id
  }
  return undefined
}

export async function readNewAntigravityParentMessages(
  brainDir: string,
  rootSessionId: string,
  roster: AntigravityChildRoster,
  state: ParentMessagesState,
  isDisposed: () => boolean
): Promise<ParentTranscriptDirective[]> {
  if (!isSafeAntigravityConversationId(rootSessionId)) {
    return []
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
    }
    return []
  }
  if (!st.isDirectory()) {
    state.dirMtimeMs = null
    state.retryCounts.clear()
    return []
  }
  const racy = st.mtimeMs >= statStartedAt - DIFF_STAMP_RACY_WRITE_MARGIN_MS
  if (!racy && state.dirMtimeMs === st.mtimeMs && state.retryCounts.size === 0) {
    return []
  }

  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }
  if (isDisposed()) {
    return []
  }
  const unseen = entries.filter(
    (name) => isCandidateMessageFile(name) && !state.seenFiles.has(name)
  )
  if (unseen.length === 0) {
    state.retryCounts.clear()
    state.dirMtimeMs = racy ? null : st.mtimeMs
    return []
  }

  const batch = unseen.slice(0, MAX_MESSAGE_FILES_PER_TICK)
  let deferredAny = unseen.length > batch.length
  const collected: { timestampMs: number; name: string; directive: ParentTranscriptDirective }[] =
    []

  for (const name of batch) {
    const read = await readBoundedUtf8(join(dir, name), MAX_MESSAGE_FILE_BYTES)
    if (isDisposed()) {
      return []
    }
    if (read.kind !== 'ok') {
      if (read.kind === 'missing') {
        state.retryCounts.delete(name)
      } else if (read.kind === 'error') {
        deferredAny = recordRetryOrRetire(state, name) || deferredAny
      } else {
        state.retryCounts.delete(name)
        state.seenFiles.add(name)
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
      state.retryCounts.delete(name)
      state.seenFiles.add(name)
      continue
    }
    const directive = parseAntigravityMessageDirective({
      sender: parsed.data.sender,
      body: parsed.data.content ?? '',
      requireExplicitSender: true
    })
    if (!directive) {
      state.retryCounts.delete(name)
      state.seenFiles.add(name)
      continue
    }
    const key = messageDirectiveDedupeKey(parsed.data.timestamp, parsed.data.sender, directive)
    const childId = targetedChildId(directive)
    if (
      childId &&
      !roster.has(childId) &&
      !hasOppositeSourceDedupeCredit(state.dedupe, 'messages', key) &&
      recordRetryOrRetire(state, name)
    ) {
      deferredAny = true
      continue
    }
    state.retryCounts.delete(name)
    state.seenFiles.add(name)
    if (consumeOrRecordMessageDedupe(state.dedupe, 'messages', key)) {
      const parsedTime = parsed.data.timestamp ? Date.parse(parsed.data.timestamp) : Number.NaN
      collected.push({
        timestampMs: Number.isFinite(parsedTime) ? parsedTime : Number.MAX_SAFE_INTEGER,
        name,
        directive
      })
    }
  }

  state.dirMtimeMs = racy || deferredAny || state.retryCounts.size > 0 ? null : st.mtimeMs
  collected.sort((a, b) => a.timestampMs - b.timestampMs || a.name.localeCompare(b.name))
  return collected.map((item) => item.directive)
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
  const directives = await readNewAntigravityParentMessages(
    ctx.brainDir,
    ctx.providerSessionId,
    ctx.roster,
    ensureParentMessagesState(queue),
    ctx.isDisposed
  )
  if (ctx.isDisposed() || directives.length === 0) {
    return
  }
  queue.items = directives
  queue.index = 0
  queue.endOffset = undefined
  await drainPending(ctx, queue)
}
