// Apply parsed Antigravity parent transcript directives and Swarm roster snapshots to the child roster.

import { readAntigravitySubagentLabel, readSubagentWakeSnapshot } from './antigravity-brain-paths'
import type { AntigravityChildRoster, TrackedAntigravityChild } from './antigravity-child-roster'
import type { ParentTranscriptDirective } from './antigravity-child-transcript-codec'
import { readSwarmMembersFile } from './antigravity-swarm-members'

export type DirectiveApplyContext = {
  brainDir: string
  providerSessionId: string
  roster: AntigravityChildRoster
  pendingInvokeLabels: string[]
  isDisposed: () => boolean
  emitStatus: (child: TrackedAntigravityChild, forceStarted?: boolean) => void
  pollChildTranscript: (child: TrackedAntigravityChild) => Promise<boolean>
}

const startWorking = (ctx: DirectiveApplyContext, child: TrackedAntigravityChild): void => {
  ctx.roster.resetForWork(child)
  ctx.emitStatus(child, true)
}

export async function syncAntigravitySwarmMembers(
  ctx: DirectiveApplyContext,
  membersPath: string,
  state: {
    stat: { mtimeMs: number; size: number }
    hasSeenSnapshot: boolean
    retryPending: boolean
  }
): Promise<void> {
  const next = await readSwarmMembersFile(membersPath, state.stat)
  if (ctx.isDisposed() || !next) {
    return
  }
  const ignoreNewStopped = !state.hasSeenSnapshot
  // Process tracked workers first so newly-stopped slots drain and free capacity before new admissions.
  const ordered = [
    ...next.members.filter((member) => ctx.roster.has(member.id)),
    ...next.members.filter((member) => !ctx.roster.has(member.id))
  ]
  let blocked = false
  for (const member of ordered) {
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
      if (ctx.isDisposed()) {
        return
      }
    }
    ctx.emitStatus(synced.child, synced.restarted)
  }
  state.hasSeenSnapshot = true
  state.retryPending = blocked
  if (!blocked) {
    state.stat = next.stat
  }
}

export async function applyAntigravityParentDirective(
  ctx: DirectiveApplyContext,
  directive: ParentTranscriptDirective
): Promise<void> {
  if (directive.kind === 'pending-label') {
    ctx.pendingInvokeLabels.push(directive.label)
    return
  }
  if (directive.kind === 'spawned') {
    const pendingLabel = ctx.pendingInvokeLabels.shift()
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
    await ctx.pollChildTranscript(stopped)
    if (ctx.isDisposed()) {
      return
    }
    ctx.emitStatus(stopped)
  }
}
