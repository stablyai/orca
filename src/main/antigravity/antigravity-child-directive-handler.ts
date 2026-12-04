// Apply parsed Antigravity parent transcript directives and Swarm roster snapshots to the child roster.

import {
  readAntigravitySubagentKilled,
  readAntigravitySubagentLabel,
  readAppendedLines,
  readSubagentWakeSnapshot,
  type FileTail
} from './antigravity-brain-paths'
import type { AntigravityChildRoster, TrackedAntigravityChild } from './antigravity-child-roster'
import { isTerminalChildState } from './antigravity-child-state'
import {
  parseParentTranscriptEntry,
  parseTranscriptLines,
  type ParentTranscriptDirective
} from './antigravity-child-transcript-codec'
import { readSwarmMembersFile, type SwarmMemberSnapshot } from './antigravity-swarm-members'

const MAX_PENDING_INVOKE_LABELS = 64

export type ParentDirectiveQueue = {
  items: ParentTranscriptDirective[]
  index: number
}

export type PendingInvokeLabel = {
  label: string
  expectedStepIndex?: number
}

export type SwarmSyncState = {
  stat: { mtimeMs: number; size: number }
  hasSeenSnapshot: boolean
  hasBlockedMembers: boolean
}

export type DirectiveApplyContext = {
  brainDir: string
  providerSessionId: string
  roster: AntigravityChildRoster
  pendingInvokeLabels: PendingInvokeLabel[]
  isDisposed: () => boolean
  isPaused: () => boolean
  emitStatus: (child: TrackedAntigravityChild, forceStarted?: boolean) => void
  pollChildTranscript: (child: TrackedAntigravityChild) => Promise<boolean>
}

const startWorking = (ctx: DirectiveApplyContext, child: TrackedAntigravityChild): void => {
  ctx.roster.resetForWork(child)
  ctx.emitStatus(child, true)
}

function recordPendingInvokeLabel(
  pending: PendingInvokeLabel[],
  label: string,
  expectedStepIndex?: number
): void {
  if (pending.length >= MAX_PENDING_INVOKE_LABELS) {
    pending.shift()
  }
  pending.push({ label, expectedStepIndex })
}

function prunePendingInvokeLabelAtStep(pending: PendingInvokeLabel[], stepIndex: number): void {
  const index = pending.findIndex((entry) => entry.expectedStepIndex === stepIndex)
  if (index !== -1) {
    pending.splice(index, 1)
  }
}

function takePendingInvokeLabel(
  pending: PendingInvokeLabel[],
  stepIndex?: number
): string | undefined {
  if (pending.length === 0) {
    return undefined
  }
  if (stepIndex !== undefined) {
    const exactIndex = pending.findIndex((entry) => entry.expectedStepIndex === stepIndex)
    if (exactIndex !== -1) {
      return pending.splice(exactIndex, 1)[0]?.label
    }
    const unindexed = pending.findIndex((entry) => entry.expectedStepIndex === undefined)
    if (unindexed !== -1) {
      return pending.splice(unindexed, 1)[0]?.label
    }
    return undefined
  }
  return pending.shift()?.label
}

async function applySubagentKilledStates(
  ctx: DirectiveApplyContext,
  members: readonly SwarmMemberSnapshot[]
): Promise<SwarmMemberSnapshot[]> {
  return Promise.all(
    members.map(async (member) =>
      isTerminalChildState(member.state) ||
      !(await readAntigravitySubagentKilled(ctx.brainDir, ctx.providerSessionId, member.id))
        ? member
        : { ...member, state: 'stopped' as const }
    )
  )
}

export async function syncAntigravitySwarmMembers(
  ctx: DirectiveApplyContext,
  membersPath: string,
  state: SwarmSyncState
): Promise<void> {
  if (ctx.isDisposed() || ctx.isPaused()) {
    return
  }
  const forceRead = state.hasBlockedMembers && ctx.roster.hasAdmissionCapacity()
  const next = await readSwarmMembersFile(membersPath, state.stat, forceRead)
  if (ctx.isDisposed() || ctx.isPaused() || !next) {
    return
  }
  const ignoreNewStopped = !state.hasSeenSnapshot
  // kill_all marks subagents/<id>.json killed without touching members.json.
  const members = await applySubagentKilledStates(ctx, next.members)
  if (ctx.isDisposed() || ctx.isPaused()) {
    return
  }
  const presentIds = new Set(members.map((member) => member.id))

  // Reconcile vanished swarm members first so their slots drain and become evictable before new admissions.
  for (const vanished of ctx.roster.stopVanishedSwarmMembers(presentIds)) {
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
    await ctx.pollChildTranscript(vanished)
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
    ctx.emitStatus(vanished)
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
  }

  // Process tracked workers first so newly-stopped slots drain and free capacity before new admissions.
  const ordered = [
    ...members.filter((member) => ctx.roster.has(member.id)),
    ...members.filter((member) => !ctx.roster.has(member.id))
  ]
  let blocked = false
  for (const member of ordered) {
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
    const synced = ctx.roster.syncSwarmMember(member, ignoreNewStopped)
    if (synced.kind === 'ignored') {
      continue
    }
    if (synced.kind === 'blocked') {
      blocked = true
      continue
    }
    if (synced.becameTerminal) {
      await ctx.pollChildTranscript(synced.child)
      if (ctx.isDisposed() || ctx.isPaused()) {
        return
      }
    }
    ctx.emitStatus(synced.child, synced.restarted)
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
  }
  state.hasSeenSnapshot = true
  state.hasBlockedMembers = blocked
  state.stat = next.stat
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
      startWorking(ctx, child)
    }
    return
  }
  for (const stopped of ctx.roster.stopWorkingSubagents(
    directive.kind === 'stop-ids' ? directive.ids : undefined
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
}

export async function pollAntigravityParentTranscript(
  ctx: DirectiveApplyContext,
  transcriptPath: string,
  tail: FileTail,
  queue: ParentDirectiveQueue
): Promise<void> {
  await drainPendingParentDirectives(ctx, queue)
  if (ctx.isDisposed() || ctx.isPaused()) {
    return
  }
  const lines = await readAppendedLines(transcriptPath, tail)
  if (ctx.isDisposed()) {
    return
  }
  const directives: ParentTranscriptDirective[] = []
  for (const entry of parseTranscriptLines(lines)) {
    directives.push(...parseParentTranscriptEntry(entry))
  }
  if (directives.length === 0) {
    return
  }
  queue.items = directives
  queue.index = 0
  await drainPendingParentDirectives(ctx, queue)
}
