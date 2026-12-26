// Reconcile a Swarm child's state with the subagent record Antigravity writes on manage_subagents kill.

import { stat } from 'node:fs/promises'
import {
  antigravityTranscriptPath,
  isSafeAntigravityConversationId,
  type FileTail
} from '../transcripts/antigravity-brain-paths'
import {
  readAntigravitySubagentKilled,
  type SubagentKilledStat
} from './antigravity-subagent-metadata'
import { isTerminalChildState } from './antigravity-child-state'
import type { AntigravityChildRoster } from './antigravity-child-roster'
import type { DirectiveApplyContext, SwarmSyncState } from './antigravity-child-directive-handler'
import { readSwarmMembersFile, type SwarmMemberSnapshot } from './antigravity-swarm-members'
import { isFileMissing } from '../../../shared/errors/errno-code'

export { readAntigravitySubagentKilled }
export { createSubagentKillWatch, SubagentKillWatch } from './antigravity-subagent-kill-watch'

const MAX_KILL_READ_RETRIES = 5
const EMPTY_SWARM_MEMBER_IDS: ReadonlySet<string> = new Set()

export async function readParentTranscriptWatermark(
  transcriptPath: string,
  tail: FileTail
): Promise<number | null> {
  try {
    const st = await stat(transcriptPath)
    return Math.max(tail.offset, tail.size, st.isFile() ? st.size : 0)
  } catch (error) {
    return isFileMissing(error) ? Math.max(tail.offset, tail.size) : null
  }
}

export function clearSettledStopAllFences(
  roster: AntigravityChildRoster,
  parentOffset: number,
  truncated = false
): void {
  for (const child of roster.values()) {
    if (
      child.stopAllFenceOffset !== undefined &&
      (truncated || parentOffset >= child.stopAllFenceOffset)
    ) {
      child.stopAllFenceOffset = undefined
    }
  }
}

async function reconcileSwarmMemberKilled(
  ctx: DirectiveApplyContext,
  member: SwarmMemberSnapshot
): Promise<{
  member: SwarmMemberSnapshot
  hasStat: boolean
  stat?: SubagentKilledStat
  retryable?: boolean
} | null> {
  if (isTerminalChildState(member.state)) {
    return { member, hasStat: false }
  }
  const existing = ctx.roster.get(member.id)
  const result = await readAntigravitySubagentKilled(
    ctx.brainDir,
    ctx.providerSessionId,
    member.id,
    existing?.subagentKilledStat
  )
  if (ctx.isDisposed() || ctx.isPaused()) {
    return null
  }
  return {
    member: result.killed ? { ...member, state: 'stopped' } : member,
    hasStat: true,
    stat: result.stat,
    retryable: result.retryable
  }
}

async function syncOneSwarmMember(
  ctx: DirectiveApplyContext,
  member: SwarmMemberSnapshot,
  ignoreNewStopped: boolean,
  getParentWatermark?: () => Promise<number | null | undefined>
): Promise<'ok' | 'blocked' | 'aborted'> {
  const isNew = getParentWatermark !== undefined
  if (!isTerminalChildState(member.state)) {
    ctx.killWatch?.prepareForMember(member.id)
  }
  try {
    const reconciled = await reconcileSwarmMemberKilled(ctx, member)
    if (!reconciled || ctx.isDisposed() || ctx.isPaused()) {
      return 'aborted'
    }
    let watermark: number | undefined
    if (isNew && !isTerminalChildState(reconciled.member.state)) {
      const nextWatermark = await getParentWatermark()
      if (nextWatermark === null || ctx.isDisposed() || ctx.isPaused()) {
        return 'aborted'
      }
      watermark = nextWatermark
    }
    const synced = ctx.roster.syncSwarmMember(reconciled.member, ignoreNewStopped)
    if (synced.kind === 'ignored') {
      return 'ok'
    }
    if (synced.kind === 'blocked') {
      return 'blocked'
    }
    if (reconciled.hasStat) {
      synced.child.subagentKilledStat = reconciled.stat
    }
    if (reconciled.retryable && !isTerminalChildState(synced.child.state)) {
      ctx.killWatch?.requeueIds([synced.child.id])
    }
    if (watermark !== undefined) {
      synced.child.stopAllFenceOffset = watermark
    }
    if (synced.becameTerminal) {
      await ctx.pollChildTranscript(synced.child)
      if (ctx.isDisposed() || ctx.isPaused()) {
        return 'aborted'
      }
    }
    ctx.emitStatus(synced.child, synced.restarted)
    return ctx.isDisposed() || ctx.isPaused() ? 'aborted' : 'ok'
  } finally {
    ctx.killWatch?.finishMember()
  }
}

export async function syncSwarmSnapshotMembers(
  ctx: DirectiveApplyContext,
  members: readonly SwarmMemberSnapshot[],
  ignoreNewStopped: boolean
): Promise<{ completed: boolean; blocked: boolean }> {
  const tracked = members.filter((member) => ctx.roster.has(member.id))
  const untracked = members.filter((member) => !ctx.roster.has(member.id))
  for (const member of tracked) {
    if (ctx.isDisposed() || ctx.isPaused()) {
      return { completed: false, blocked: false }
    }
    if ((await syncOneSwarmMember(ctx, member, ignoreNewStopped)) === 'aborted') {
      return { completed: false, blocked: false }
    }
  }

  let watermarkLoaded = false
  let cachedWatermark: number | null | undefined
  const getParentWatermark = async (): Promise<number | null | undefined> => {
    if (!watermarkLoaded) {
      watermarkLoaded = true
      cachedWatermark = await ctx.readParentStopAllWatermark?.()
    }
    return cachedWatermark
  }

  let blocked = false
  for (const member of untracked) {
    if (ctx.isDisposed() || ctx.isPaused()) {
      return { completed: false, blocked }
    }
    if (
      !isSafeAntigravityConversationId(member.id) ||
      member.id === ctx.providerSessionId ||
      (ignoreNewStopped && member.state === 'stopped')
    ) {
      continue
    }
    // Check capacity before reading metadata so overflow snapshots do not repeatedly read rejected members.
    if (!ctx.roster.hasAdmissionCapacity()) {
      blocked = true
      break
    }
    const outcome = await syncOneSwarmMember(ctx, member, ignoreNewStopped, getParentWatermark)
    if (outcome === 'aborted') {
      return { completed: false, blocked }
    }
    if (outcome === 'blocked') {
      blocked = true
      break
    }
  }
  return { completed: true, blocked }
}

async function stopAndDrainVanishedSwarmMembers(
  ctx: DirectiveApplyContext,
  presentIds: ReadonlySet<string>
): Promise<boolean> {
  for (const vanished of ctx.roster.stopVanishedSwarmMembers(presentIds)) {
    if (ctx.isDisposed() || ctx.isPaused()) {
      return false
    }
    await ctx.pollChildTranscript(vanished)
    if (ctx.isDisposed() || ctx.isPaused()) {
      return false
    }
    ctx.emitStatus(vanished)
    if (ctx.isDisposed() || ctx.isPaused()) {
      return false
    }
  }
  return true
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
  if (ctx.isDisposed() || ctx.isPaused()) {
    return
  }
  if (next.kind === 'missing') {
    ctx.killWatch?.takeTargets()
    state.hasSeenSnapshot = true
    state.hasBlockedMembers = false
    state.stat = { mtimeMs: 0, size: 0 }
    await stopAndDrainVanishedSwarmMembers(ctx, EMPTY_SWARM_MEMBER_IDS)
    return
  }
  if (next.kind !== 'snapshot') {
    if (next.kind === 'unchanged' && next.stat) {
      state.stat = next.stat
    }
    await stopKilledSwarmChildren(ctx)
    return
  }
  const ignoreNewStopped = !state.hasSeenSnapshot
  const presentIds = new Set(next.members.map((member) => member.id))
  ctx.killWatch?.takeTargets()
  // Until this snapshot is fully applied, no cached content describes the roster.
  state.stat = { mtimeMs: 0, size: 0 }

  // Reconcile vanished swarm members first so their slots drain and become evictable before new admissions.
  if (!(await stopAndDrainVanishedSwarmMembers(ctx, presentIds))) {
    return
  }

  const synced = await syncSwarmSnapshotMembers(ctx, next.members, ignoreNewStopped)
  if (!synced.completed) {
    return
  }
  state.hasSeenSnapshot = true
  state.hasBlockedMembers = synced.blocked
  state.stat = next.stat
}

/** A server restart ends every run, but its Swarm members stay on the team until killed. */
export async function haltSwarmForServerRestart(
  ctx: DirectiveApplyContext,
  noticeEnd = Infinity
): Promise<void> {
  ctx.killWatch?.markSweepAll()
  await stopKilledSwarmChildren(ctx)
  for (const child of ctx.roster.values()) {
    if (
      child.kind !== 'swarm' ||
      (child.parkedUntilOffset === undefined &&
        (child.state !== 'working' || (child.stopAllFenceOffset ?? -1) >= noticeEnd))
    ) {
      continue
    }
    const written = await stat(antigravityTranscriptPath(ctx.brainDir, child.id)).catch(() => null)
    if (ctx.isDisposed()) {
      return
    }
    // What the ended run already wrote is still shown, but only later output is new work.
    child.parkedUntilOffset = written?.size ?? child.tail.offset
    child.state = 'idle'
    ctx.emitStatus(child)
  }
}

export async function stopKilledSwarmChildren(
  ctx: DirectiveApplyContext,
  includeSweepAll = true
): Promise<void> {
  const targets = ctx.killWatch ? ctx.killWatch.takeTargets(includeSweepAll) : 'all'
  if (targets === null) {
    return
  }
  const candidates =
    targets === 'all'
      ? [...ctx.roster.values()].filter(
          (child) => child.kind === 'swarm' && !isTerminalChildState(child.state)
        )
      : [...targets].flatMap((id) => {
          const child = ctx.roster.get(id)
          return child && child.kind === 'swarm' && !isTerminalChildState(child.state)
            ? [child]
            : []
        })

  for (let index = 0; index < candidates.length; index += 1) {
    const child = candidates[index]
    if (ctx.isDisposed() || ctx.isPaused()) {
      ctx.killWatch?.requeueIds(candidates.slice(index).map((item) => item.id))
      return
    }
    const result = await readAntigravitySubagentKilled(
      ctx.brainDir,
      ctx.providerSessionId,
      child.id,
      child.subagentKilledStat
    )
    if (ctx.isDisposed() || ctx.isPaused()) {
      ctx.killWatch?.requeueIds(candidates.slice(index).map((item) => item.id))
      return
    }
    if (result.retryable) {
      const failures = (child.killReadFailures ?? 0) + 1
      child.killReadFailures = failures
      if (failures < MAX_KILL_READ_RETRIES) {
        ctx.killWatch?.requeueIds([child.id])
      }
      continue
    }
    child.killReadFailures = 0
    child.subagentKilledStat = result.stat
    if (!result.killed) {
      continue
    }
    const stopped = ctx.roster.stopSwarmChild(child.id)
    if (!stopped) {
      continue
    }
    await ctx.pollChildTranscript(stopped)
    if (ctx.isDisposed() || ctx.isPaused()) {
      return
    }
    ctx.emitStatus(stopped)
  }
}
