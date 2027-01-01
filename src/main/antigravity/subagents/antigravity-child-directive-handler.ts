// Apply parsed Antigravity parent transcript directives and Swarm roster snapshots to the child roster.

import { stat } from 'node:fs/promises'
import {
  readAppendedLinesResult,
  seedFileTailAtEnd,
  type FileTail
} from '../transcripts/antigravity-brain-paths'
import {
  readAntigravitySubagentLabel,
  readExistingSubagentSnapshots,
  readSubagentWakeSnapshot
} from './antigravity-subagent-metadata'
import {
  isTerminalChildState,
  type AntigravityChildRoster,
  type TrackedAntigravityChild
} from './antigravity-child-roster'
import {
  parseParentTranscriptEntry,
  prunePendingInvokeLabelAtStep,
  recordPendingInvokeLabel,
  takePendingInvokeLabel,
  type ParentTranscriptDirective,
  type PendingInvokeLabel
} from './antigravity-child-parent-directives'
import { parseTranscriptLine } from './antigravity-child-transcript-codec'
import {
  clearSettledStopAllFences,
  haltSwarmForServerRestart,
  syncAntigravitySwarmMembers,
  type SubagentKillWatch
} from './antigravity-swarm-kill-reconciliation'
import type { CachedFileStat } from '../transcripts/antigravity-racy-stat'

export type ParentDirectiveQueue = {
  items: ParentTranscriptDirective[]
  index: number
  endOffset?: number
  caughtUpAt?: number
  unavailable?: boolean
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
  pendingWakes?: Map<number, string>
  killWatch?: SubagentKillWatch
  readParentStopAllWatermark?: () => Promise<number | null | undefined>
  isDisposed: () => boolean
  isPaused: () => boolean
  now?: () => number
  onBackgroundCommandsStopped?: (stoppedAt: number) => void
  emitStatus: (child: TrackedAntigravityChild, forceStarted?: boolean) => void
  pollChildTranscript: (child: TrackedAntigravityChild) => Promise<boolean>
}

const startWorking = (ctx: DirectiveApplyContext, child: TrackedAntigravityChild): void => {
  ctx.roster.resetForWork(child)
  ctx.emitStatus(child, true)
}

export async function applyAntigravityParentDirective(
  ctx: DirectiveApplyContext,
  directive: ParentTranscriptDirective,
  noticeTime?: number
): Promise<void> {
  if (directive.kind === 'clear-pending-labels') {
    ctx.pendingInvokeLabels.length = 0
    ctx.pendingWakes?.clear()
    return
  }
  if (directive.kind === 'pending-label') {
    recordPendingInvokeLabel(ctx.pendingInvokeLabels, directive.label, directive.expectedStepIndex)
    return
  }
  if (directive.kind === 'pending-wake') {
    ctx.pendingWakes ??= new Map()
    ctx.pendingWakes.set(directive.expectedStepIndex, directive.id)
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
      child.lastNoticeAt = undefined
      child.workStartedAt = Date.parse(directive.createdAt ?? '') || 0
      startWorking(ctx, child)
    }
    return
  }
  if (directive.kind === 'idle') {
    const child = ctx.roster.get(directive.id)
    if (child?.kind === 'subagent' && !isTerminalChildState(child.state)) {
      const drained = await ctx.pollChildTranscript(child)
      if (!ctx.isDisposed()) {
        child.lastNoticeAt = noticeTime
        ctx.roster.markCompleted(child, drained)
        ctx.emitStatus(child)
      }
    }
    return
  }
  if (directive.kind === 'failed') {
    const child = ctx.roster.get(directive.id)
    if (child?.kind === 'subagent' && !isTerminalChildState(child.state)) {
      child.lastNoticeAt = noticeTime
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
  if (directive.kind === 'tool-result-settled') {
    const id = ctx.pendingWakes?.get(directive.stepIndex)
    if (!id) {
      prunePendingInvokeLabelAtStep(ctx.pendingInvokeLabels, directive.stepIndex)
      return
    }
    ctx.pendingWakes?.delete(directive.stepIndex)
    let child = ctx.roster.reopenSubagent(id)
    if (!child) {
      const snap = await readSubagentWakeSnapshot(ctx.brainDir, ctx.providerSessionId, id)
      if (ctx.isDisposed()) {
        return
      }
      if (snap) {
        ctx.roster.seedRetired(snap.id, snap.label, snap.tail)
        child = ctx.roster.reopenSubagent(snap.id)
      }
    }
    const sentAt = Date.parse(directive.createdAt ?? '') || 0
    if (child && (child.lastNoticeAt === undefined || child.lastNoticeAt < sentAt)) {
      child.workStartedAt = sentAt
      if (child.state !== 'working') {
        startWorking(ctx, child)
      } else if (child.turnEnded) {
        // Held open by its own work: its earlier reply does not answer this message.
        child.repliedToParent = false
      }
    }
    return
  }
  if (directive.kind === 'stop-commands') {
    ctx.onBackgroundCommandsStopped?.(directive.stoppedAt)
    return
  }
  const serverRestart = directive.kind === 'server-restart'
  if (serverRestart && noticeTime === undefined) {
    await haltSwarmForServerRestart(ctx, directive.endOffset)
  }
  for (const stopped of ctx.roster.stopWorkingSubagents(
    directive.kind === 'stop-ids' ? directive.ids : undefined,
    directive.kind === 'stop-all' ? directive.endOffset : undefined,
    noticeTime,
    serverRestart
  )) {
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
    stopped.lastNoticeAt = noticeTime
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
  const caughtUpAt = queue.caughtUpAt
  const startedAt = ctx.now?.() ?? Date.now()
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
  queue.unavailable = status !== 'observed'
  const truncated = status === 'observed' && tail.offset < prevOffset
  // An undated line can only prove a stop for work that predates a clean read.
  queue.caughtUpAt =
    status === 'observed' && tail.offset >= tail.size && !tail.remainder.length
      ? startedAt
      : undefined
  const directives: ParentTranscriptDirective[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const entry = parseTranscriptLine(lines[index])
    if (entry) {
      directives.push(
        ...parseParentTranscriptEntry(
          entry,
          lineEndOffsets?.[index],
          truncated ? undefined : caughtUpAt
        )
      )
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
  onHasSwarmFile: () => void
): Promise<void> {
  await seedFileTailAtEnd(parentTranscriptPath, parentTail)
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
  flushAllPending: () => boolean,
  reconcileInbox: () => Promise<void>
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
  if (parentTail.offset >= parentTail.size && !parentTail.remainder.length) {
    await reconcileInbox()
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
