// COMPAT(hosts-before-v1.4.324): v1.4.324 (#82223) added closedTerminalSurfaces so quiet
// workspaces retire closed unbound mirrors on the first frame. Remove once OLDEST_ACCEPTED_SERVER >= v1.4.324.
import { AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { BoundedMap } from '#shared/collections/bounded-map'
import { TERMINAL_AGENT_ID_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { useAppStore } from '@/store/index'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '@/runtime/native-chat/local-sessions/local-structured-session-owner'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { otherRuntimeOwningWorktree } from '@/runtime/web-session-tabs-sync/identity/session-tabs-frame-owner'
import { refreshWebRuntimeSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import {
  latestReceivedSessionTabsSnapshotByWorktree as rawByWt,
  latestSessionTabsSnapshotByWorktree as appliedByWt,
  replayableSessionTabsSnapshotByWorktree as replayableByWt,
  sessionTabsFreshnessKey,
  sessionTabsRemovalWatermarkByWorktree as watermarkByWt,
  type SnapshotFreshness
} from '@/runtime/web-session-tabs-sync/state'
import {
  isCurrentSessionTabsRuntimeFrame,
  isRetiredSessionTabsPublicationEpoch
} from '@/runtime/web-session-tabs-sync/tracking/publisher-identity-fences'
import { getWebSessionTabsTrackingGeneration } from '@/runtime/web-session-tabs-sync/tracking/tracking-lifecycle'
import { hasFirstSurfaceInventoryAbsence } from '../evidence/web-session-terminal-orphan-recovery-cache'
import {
  isValidReadySurface,
  surfaceKey,
  terminalLayoutLeafIds
} from '../surfaces/web-session-terminal-orphan-recovery-surface-index'
import type { UnresolvedRecoverySurface } from '../surfaces/web-session-terminal-orphan-recovery-surface'

const CLOSED_TAB_RULE_MIN = '1.4.257'
const CLOSED_SURFACES_MIN = '1.4.324'
const RECHECK_DELAY_MS = 5_000

const issuedHandles = new BoundedMap<string, true>({ maxEntries: 512 })
const attemptedFrames = new BoundedMap<string, string>({ maxEntries: 512 })
const activeRecheckFrames = new Map<
  string,
  { frameTag: string; surfaceKeys: ReadonlySet<string> }
>()
const pendingTimers = new Map<
  string,
  { timer: ReturnType<typeof setTimeout>; rt: string; frameTag: string }
>()

type PendingRecheck = {
  environmentId: string
  runtimeId: string
  pairingRevision?: number
  snapshot: RuntimeMobileSessionTabsResult
  surfaces: readonly UnresolvedRecoverySurface[]
}
const pendingRechecks = new WeakMap<RuntimeMobileSessionTabsResult, PendingRecheck>()

type PostApplyFrame = {
  environmentId: string
  worktreeId: string
  source?: RuntimeMobileSessionTabsResult
  expectedEnvironmentConnectionGeneration?: number
  expectedEnvironmentPairingRevision?: number
  expectedTrackingGeneration?: number
}

const handleKey = (env: string, rt: string, wt: string, key: string) =>
  `${env}\0${rt}\0${wt}\0${key}`
const sameFreshness = (a?: SnapshotFreshness, b?: SnapshotFreshness) =>
  a === undefined
    ? b === undefined
    : b !== undefined &&
      a.publicationEpoch === b.publicationEpoch &&
      a.snapshotVersion === b.snapshotVersion

function verifiedHost(env: string, rev?: number, expectedRt?: string) {
  const entry = readRuntimeHostStatusEntry(env)
  const snap = entry?.snapshot
  const expectedRev = rev ?? getRuntimeEnvironmentRevision(env)
  if (!snap || snap.retired || snap.verification !== 'verified') {
    return null
  }
  if (expectedRev !== undefined && snap.pairingRevision !== expectedRev) {
    return null
  }
  const rt = snap.status?.runtimeId?.trim() ?? ''
  if (!snap.status || !rt || (expectedRt && rt !== expectedRt)) {
    return null
  }
  return {
    rt,
    version: snap.status.appVersion?.trim() || entry.appVersion?.trim() || '',
    caps: snap.status.capabilities
  }
}

/** Classifies a verified host for #40692 (v1.4.257+ disconnected=owned) and delayed recheck (v1.4.257-v1.4.323). */
export function classifyHostClosedTabSupport(env: string, rev?: number, expectedRt?: string) {
  const info = verifiedHost(env, rev, expectedRt)
  const appliesClosedTabRule =
    info !== null &&
    (info.caps?.includes(TERMINAL_AGENT_ID_RUNTIME_CAPABILITY) === true ||
      (info.version.length > 0 && hasReachedAppVersion(info.version, CLOSED_TAB_RULE_MIN)))
  const hasClosedSurfaces =
    info !== null &&
    (info.caps?.includes(AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY) === true ||
      (info.version.length > 0 && hasReachedAppVersion(info.version, CLOSED_SURFACES_MIN)))
  return {
    verifiedRuntimeId: info?.rt ?? null,
    appliesClosedTabRule,
    delayedRecheckRuntimeId: appliesClosedTabRule && !hasClosedSurfaces ? info.rt : null
  }
}

/** True only while this worktree's 5s delayed recheck is actively confirming this specific pane on the same quiet frame. */
export function isApprovedSameFrameRecheck(
  env: string,
  rt: string | undefined,
  wt: string,
  epoch: string,
  version: number,
  key: string
): boolean {
  const active = rt ? activeRecheckFrames.get(`${env}\0${rt}\0${wt}`) : undefined
  return (
    active !== undefined &&
    active.frameTag === `${epoch}\0${version}` &&
    active.surfaceKeys.has(key)
  )
}

/** True when the worktree's latest applied frame already stands at this exact (publicationEpoch, snapshotVersion). */
export function isAlreadyAppliedSameFrame(
  env: string,
  wt: string,
  epoch: string,
  version: number
): boolean {
  const applied = appliedByWt.get(sessionTabsFreshnessKey(env, wt))
  return applied?.publicationEpoch === epoch && applied.snapshotVersion === version
}

/** True when an inbound snapshot is current enough to record host handles or clear unbound absences. */
export function canSnapshotClearUnboundAbsences(
  env: string,
  snapshot: RuntimeMobileSessionTabsResult,
  expectedRt?: string
): boolean {
  const key = sessionTabsFreshnessKey(env, snapshot.worktree)
  const raw = rawByWt.get(key)
  const applied = appliedByWt.get(key)
  return (
    isCurrentSessionTabsRuntimeFrame(env, expectedRt) &&
    !isRetiredSessionTabsPublicationEpoch(key, snapshot.publicationEpoch) &&
    (!raw ||
      (raw.publicationEpoch === snapshot.publicationEpoch &&
        snapshot.snapshotVersion >= raw.snapshotVersion)) &&
    (!applied ||
      applied.publicationEpoch !== snapshot.publicationEpoch ||
      snapshot.snapshotVersion >= applied.snapshotVersion)
  )
}

export function noteHostIssuedPaneHandle(
  env: string,
  wt: string,
  key: string,
  rev?: number,
  expectedRt?: string
): void {
  const rt = expectedRt?.trim() || verifiedHost(env, rev)?.rt || ''
  if (rt && isCurrentSessionTabsRuntimeFrame(env, rt)) {
    issuedHandles.set(handleKey(env, rt, wt, key), true)
  }
}

export function noteHostIssuedPaneHandles(
  env: string,
  snapshot: RuntimeMobileSessionTabsResult,
  rev?: number,
  expectedRt?: string
): void {
  for (const tab of snapshot.tabs) {
    if (tab.type === 'terminal' && isValidReadySurface(tab)) {
      noteHostIssuedPaneHandle(
        env,
        snapshot.worktree,
        surfaceKey(tab.parentTabId, tab.leafId),
        rev,
        expectedRt
      )
    }
  }
}

export const hasHostIssuedPaneHandle = (env: string, rt: string, wt: string, key: string) =>
  issuedHandles.has(handleKey(env, rt, wt, key))

export function recordPendingUnboundAbsenceRecheck(
  snapshot: RuntimeMobileSessionTabsResult,
  pending: PendingRecheck
): void {
  if (pending.surfaces.length > 0) {
    pendingRechecks.set(snapshot, pending)
  }
}

function cancelTimer(key: string): void {
  const entry = pendingTimers.get(key)
  if (entry !== undefined) {
    clearTimeout(entry.timer)
    pendingTimers.delete(key)
  }
}

/** Schedules one delayed session.tabs.list refresh for a quiet v1.4.257-v1.4.323 workspace after a first absence. */
export function scheduleUnboundAbsenceRecheckAfterApply(frame: PostApplyFrame): void {
  const { environmentId: env, worktreeId: wt, source } = frame
  const timerKey = `${env}\0${wt}`
  if (!source || env === LOCAL_STRUCTURED_SESSION_OWNER) {
    cancelTimer(timerKey)
    return
  }
  const pending = pendingRechecks.get(source)
  pendingRechecks.delete(source)
  if (!pending || pending.environmentId !== env) {
    cancelTimer(timerKey)
    return
  }
  const rev =
    frame.expectedEnvironmentPairingRevision ??
    pending.pairingRevision ??
    getRuntimeEnvironmentRevision(env)
  const rt = classifyHostClosedTabSupport(env, rev, pending.runtimeId).delayedRecheckRuntimeId
  if (!rt) {
    cancelTimer(timerKey)
    return
  }
  const frameTag = `${source.publicationEpoch}\0${source.snapshotVersion}`
  const existing = pendingTimers.get(timerKey)
  if (existing && existing.rt === rt && existing.frameTag === frameTag) {
    return
  }
  cancelTimer(timerKey)
  const connGen =
    frame.expectedEnvironmentConnectionGeneration ?? getRuntimeEnvironmentConnectionGeneration(env)
  const trackGen = frame.expectedTrackingGeneration ?? getWebSessionTabsTrackingGeneration(env)
  const fKey = sessionTabsFreshnessKey(env, wt)
  const rawBase = rawByWt.get(fKey)
  const appliedBase = appliedByWt.get(fKey)
  const watermark = watermarkByWt.get(fKey) ?? 0
  const attemptKey = `${env}\0${rt}\0${wt}`
  if (attemptedFrames.peek(attemptKey) === frameTag) {
    return
  }

  // Passed to refreshWebRuntimeSessionTabsSnapshot: must not check raw/applied baselines that refresh itself advances.
  const isEnvCurrent = () =>
    getRuntimeEnvironmentRevision(env) === rev &&
    getRuntimeEnvironmentConnectionGeneration(env) === connGen &&
    getWebSessionTabsTrackingGeneration(env) === trackGen &&
    isCurrentSessionTabsRuntimeFrame(env, rt) &&
    classifyHostClosedTabSupport(env, rev, rt).delayedRecheckRuntimeId === rt &&
    !isFrameDrawnServerWorkspace(env, wt) &&
    otherRuntimeOwningWorktree(useAppStore.getState(), env, wt) === null

  const pendingSurfaceKeys = (): Set<string> => {
    const rawNow = rawByWt.get(fKey)
    if (
      !isEnvCurrent() ||
      isRetiredSessionTabsPublicationEpoch(fKey, source.publicationEpoch) ||
      replayableByWt.has(fKey) ||
      (watermarkByWt.get(fKey) ?? 0) !== watermark ||
      !sameFreshness(appliedBase, appliedByWt.get(fKey)) ||
      !sameFreshness(rawBase, rawNow) ||
      rawNow?.runtimeId !== rawBase?.runtimeId
    ) {
      return new Set()
    }
    const state = useAppStore.getState()
    const eligible = new Set<string>()
    for (const surface of pending.surfaces) {
      const localId = toWebTerminalSurfaceTabId(surface.tabId)
      const layout = state.terminalLayoutsByTabId[localId]
      if (
        hasFirstSurfaceInventoryAbsence({
          environmentId: env,
          snapshot: pending.snapshot,
          surface,
          expectedEnvironmentPairingRevision: pending.pairingRevision,
          expectedRuntimeId: rt
        }) &&
        (state.tabsByWorktree[wt] ?? []).some((tab) => tab.id === localId) &&
        terminalLayoutLeafIds(layout).some(
          (leaf) => !leaf.offTree && leaf.leafId === surface.leafId
        ) &&
        !layout?.ptyIdsByLeafId?.[surface.leafId]
      ) {
        eligible.add(surface.surfaceKey)
      }
    }
    return eligible
  }

  if (pendingSurfaceKeys().size === 0) {
    return
  }
  attemptedFrames.set(attemptKey, frameTag)
  const timer = setTimeout(() => {
    if (pendingTimers.get(timerKey)?.timer === timer) {
      pendingTimers.delete(timerKey)
    }
    const surfaceKeys = pendingSurfaceKeys()
    if (surfaceKeys.size === 0) {
      return
    }
    const active = { frameTag, surfaceKeys }
    activeRecheckFrames.set(attemptKey, active)
    void refreshWebRuntimeSessionTabsSnapshot(env, wt, {
      expectedEnvironmentPairingRevision: rev,
      acceptCurrentSnapshot: true,
      afterCurrentInFlight: true,
      background: true,
      isCurrent: isEnvCurrent
    }).finally(() => {
      if (activeRecheckFrames.get(attemptKey) === active) {
        activeRecheckFrames.delete(attemptKey)
      }
    })
  }, RECHECK_DELAY_MS)
  pendingTimers.set(timerKey, { timer, rt, frameTag })
}

function dropMatching(match: (key: string) => boolean): void {
  for (const map of [issuedHandles, attemptedFrames, activeRecheckFrames]) {
    for (const key of map.keys()) {
      if (match(key)) {
        map.delete(key)
      }
    }
  }
}

export function clearUnboundAbsenceRecheckStateForWorktree(env: string, wt: string): void {
  cancelTimer(`${env}\0${wt}`)
  dropMatching(
    (key) => key.startsWith(`${env}\0`) && (key.includes(`\0${wt}\0`) || key.endsWith(`\0${wt}`))
  )
}

export function clearUnboundAbsenceRecheckStateForEnvironment(env: string): void {
  const prefix = `${env}\0`
  for (const key of pendingTimers.keys()) {
    if (key.startsWith(prefix)) {
      cancelTimer(key)
    }
  }
  dropMatching((key) => key.startsWith(prefix))
}

export function resetUnboundAbsenceRecheckStateForTests(): void {
  for (const entry of pendingTimers.values()) {
    clearTimeout(entry.timer)
  }
  pendingTimers.clear()
  issuedHandles.clear()
  attemptedFrames.clear()
  activeRecheckFrames.clear()
}
