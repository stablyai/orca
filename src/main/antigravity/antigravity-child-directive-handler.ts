// Apply parsed Antigravity parent transcript/inbox directives and Swarm snapshots to the child roster.

import { stat } from 'node:fs/promises'
import {
  readAppendedLinesResult,
  seedFileTailAtEnd,
  type FileTail
} from './antigravity-brain-paths'
import {
  ensureParentMessagesState,
  pollAntigravityParentMessages,
  seedAntigravityParentMessages,
  type ParentMessagesState
} from './antigravity-child-parent-messages'
import {
  parseParentTranscriptEntry,
  prunePendingInvokeLabelAtStep,
  recordPendingInvokeLabel,
  takePendingInvokeLabel,
  type ParentTranscriptDirective,
  type PendingInvokeLabel
} from './antigravity-child-parent-directives'
import {
  isTerminalChildState,
  type AntigravityChildRoster,
  type TrackedAntigravityChild
} from './antigravity-child-roster'
import type { ParentStopAllWatermark } from './antigravity-child-state'
import { parseTranscriptLine } from './antigravity-child-transcript-codec'
import type { CachedFileStat } from './antigravity-racy-stat'
import {
  readAntigravitySubagentLabel,
  readExistingSubagentSnapshots,
  readSubagentWakeSnapshot
} from './antigravity-subagent-metadata'
import {
  clearSettledStopAllFences,
  syncAntigravitySwarmMembers,
  type SubagentKillWatch
} from './antigravity-swarm-kill-reconciliation'

export { syncAntigravitySwarmMembers }

export type ParentDirectiveQueue = {
  items: ParentTranscriptDirective[]
  index: number
  endOffset?: number
  messages?: ParentMessagesState
}

export type SwarmSyncState = {
  stat: CachedFileStat
  hasSeenSnapshot: boolean
  hasBlockedMembers: boolean
}

export type DirectiveApplyContext = {
  brainDir: string
  providerSessionId: string
  roster: AntigravityChildRoster
  pendingInvokeLabels: PendingInvokeLabel[]
  killWatch?: SubagentKillWatch
  readParentStopAllWatermark?: () => Promise<ParentStopAllWatermark | null | undefined>
  isDisposed: () => boolean
  isPaused: () => boolean
  emitStatus: (child: TrackedAntigravityChild, forceStarted?: boolean) => void
  pollChildTranscript: (child: TrackedAntigravityChild) => Promise<boolean>
}

const startWorking = (ctx: DirectiveApplyContext, child: TrackedAntigravityChild): void => {
  ctx.roster.resetForWork(child)
  ctx.emitStatus(child, true)
}

export async function applyAntigravityParentDirective(
  ctx: DirectiveApplyContext,
  directive: ParentTranscriptDirective
): Promise<void> {
  if (directive.kind === 'clear-pending-labels') {
    ctx.pendingInvokeLabels.length = 0
    return
  }
  if (directive.kind === 'pending-label') {
    recordPendingInvokeLabel(ctx.pendingInvokeLabels, directive.label, directive.expectedStepIndex)
    return
  }
  if (directive.kind === 'tool-result-settled') {
    prunePendingInvokeLabelAtStep(ctx.pendingInvokeLabels, directive.stepIndex)
    return
  }
  if (directive.kind === 'spawned') {
    const pendingLabel = takePendingInvokeLabel(ctx.pendingInvokeLabels, directive.stepIndex)
    const metaLabel = await readAntigravitySubagentLabel(
      ctx.brainDir,
      ctx.providerSessionId,
      directive.id
    )
    if (ctx.isDisposed()) {
      return
    }
    const child = ctx.roster.ensure(
      directive.id,
      'subagent',
      metaLabel ?? pendingLabel ?? 'Subagent',
      'working'
    )
    if (child) {
      child.startedAtMs = directive.createdAtMs
      startWorking(ctx, child)
    }
    return
  }
  if (directive.kind === 'idle') {
    const child = ctx.roster.get(directive.id)
    if (child?.kind === 'subagent') {
      const drained = await ctx.pollChildTranscript(child)
      if (!ctx.isDisposed()) {
        ctx.roster.markCompleted(child, drained)
        ctx.emitStatus(child)
      }
    }
    return
  }
  if (directive.kind === 'failed') {
    const child = ctx.roster.get(directive.id)
    if (child?.kind === 'subagent' && !isTerminalChildState(child.state)) {
      ctx.roster.markFailed(child, directive.error)
      await ctx.pollChildTranscript(child)
      if (!ctx.isDisposed()) {
        ctx.emitStatus(child)
      }
    }
    return
  }
  if (directive.kind === 'child-message') {
    const child = ctx.roster.get(directive.id)
    if (child?.kind === 'subagent' && child.state === 'working') {
      child.repliedToParent = true
      child.needsPostReplyDrain = true
      await ctx.pollChildTranscript(child)
    }
    return
  }
  if (directive.kind === 'wake') {
    let child = ctx.roster.reopenSubagent(directive.id)
    if (!child) {
      const snap = await readSubagentWakeSnapshot(ctx.brainDir, ctx.providerSessionId, directive.id)
      if (ctx.isDisposed()) {
        return
      }
      if (snap) {
        ctx.roster.seedRetired(snap.id, snap.label, snap.tail)
        child = ctx.roster.reopenSubagent(snap.id)
      }
    }
    if (child && child.state !== 'working') {
      child.startedAtMs = directive.createdAtMs
      startWorking(ctx, child)
    }
    return
  }
  for (const stopped of ctx.roster.stopWorkingSubagents(
    directive.kind === 'stop-ids' ? directive.ids : undefined,
    directive.kind === 'stop-all' ? directive.endOffset : undefined,
    directive.kind === 'stop-all' ? directive.inboxFile : undefined,
    directive.kind === 'stop-all' ? directive.timestampMs : undefined
  )) {
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
    await ctx.pollChildTranscript(stopped)
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
    ctx.emitStatus(stopped)
  }
}

export async function drainPendingParentDirectives(
  ctx: DirectiveApplyContext,
  queue: ParentDirectiveQueue
): Promise<void> {
  while (queue.index < queue.items.length) {
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
    const directive = queue.items[queue.index]
    queue.index += 1
    await applyAntigravityParentDirective(ctx, directive)
  }
  queue.items = []
  queue.index = 0
  queue.endOffset = undefined
}

export async function pollAntigravityParentTranscript(
  ctx: DirectiveApplyContext,
  transcriptPath: string,
  tail: FileTail,
  queue: ParentDirectiveQueue
): Promise<void> {
  const drainedOffset = queue.endOffset
  await drainPendingParentDirectives(ctx, queue)
  if (ctx.isDisposed() || ctx.isPaused()) {
    return
  }
  if (drainedOffset !== undefined) {
    clearSettledStopAllFences(ctx.roster, drainedOffset)
  }
  const prevOffset = tail.offset
  const { lines, lineEndOffsets, status } = await readAppendedLinesResult(
    transcriptPath,
    tail,
    undefined,
    undefined,
    true
  )
  if (ctx.isDisposed()) {
    return
  }
  const truncated = status === 'observed' && tail.offset < prevOffset
  const dedupe = ensureParentMessagesState(queue).dedupe
  const directives: ParentTranscriptDirective[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const entry = parseTranscriptLine(lines[index])
    if (entry) {
      directives.push(...parseParentTranscriptEntry(entry, lineEndOffsets?.[index], dedupe))
    }
  }
  if (directives.length === 0) {
    if (status === 'observed') {
      clearSettledStopAllFences(ctx.roster, tail.offset, truncated)
    }
    return
  }
  queue.items = directives
  queue.index = 0
  queue.endOffset = tail.offset
  await drainPendingParentDirectives(ctx, queue)
  if (!ctx.isDisposed() && !ctx.isPaused() && queue.index >= queue.items.length) {
    clearSettledStopAllFences(ctx.roster, tail.offset, truncated)
  }
}

export async function seedAntigravityObserverState(
  ctx: DirectiveApplyContext,
  parentTranscriptPath: string,
  parentTail: FileTail,
  membersPath: string,
  swarmState: SwarmSyncState,
  onHasSwarmFile: () => void,
  parentDirectiveQueue?: ParentDirectiveQueue
): Promise<void> {
  await seedFileTailAtEnd(parentTranscriptPath, parentTail)
  if (parentDirectiveQueue) {
    await seedAntigravityParentMessages(
      ctx.brainDir,
      ctx.providerSessionId,
      ensureParentMessagesState(parentDirectiveQueue)
    )
  }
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

export async function runAntigravityChildPollTick(
  ctx: DirectiveApplyContext,
  membersPath: string,
  swarmState: SwarmSyncState,
  parentTranscriptPath: string,
  parentTail: FileTail,
  parentDirectiveQueue: ParentDirectiveQueue,
  flushAllPending: () => boolean
): Promise<void> {
  if (!flushAllPending()) {
    return
  }
  await syncAntigravitySwarmMembers(ctx, membersPath, swarmState)
  if (ctx.isDisposed() || ctx.isPaused()) {
    return
  }
  await pollAntigravityParentTranscript(ctx, parentTranscriptPath, parentTail, parentDirectiveQueue)
  if (ctx.isDisposed() || ctx.isPaused()) {
    return
  }
  await pollAntigravityParentMessages(ctx, parentDirectiveQueue, drainPendingParentDirectives)
  if (ctx.isDisposed() || ctx.isPaused()) {
    return
  }
  for (const child of ctx.roster.values()) {
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
    if (ctx.roster.shouldPollTranscript(child)) {
      await ctx.pollChildTranscript(child)
    }
  }
}
