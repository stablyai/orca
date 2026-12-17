import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalAgentAttentionEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import type {
  HostSessionMirrorPatchFrame,
  HostSessionMirrorPatchVerdict
} from '../hydration/mirror-settle'
import { latestSessionTabsSnapshotByWorktree, sessionTabsFreshnessKey } from '../state'
import { sessionTabsFrameOtherOwner } from '../identity/session-tabs-frame-owner'
import {
  clearAttentionHostClocks,
  isFreshLegacyAttention,
  observeAttentionHostClock
} from '../snapshots/attention-host-clock'
import { useAppStore } from '@/store/index'
import {
  attentionRow,
  ATTENTION_HOLD_MS,
  attentionStamp,
  type MirrorCompletionNotification
} from '../snapshots/wake-attention-edge'
import {
  announceSilentAttention,
  clearSilentAttention,
  remaining,
  type AttentionFence
} from './silent-mirror-attention'

type SessionMirrorWaker = (environmentId: string, holdMs: number) => void
type PendingWake = AttentionFence & {
  edge: TerminalAgentAttentionEvent['edge']
  expiry: ReturnType<typeof setTimeout>
}

const wakers = new Set<SessionMirrorWaker>()
const pending = new Set<PendingWake>()

function acceptSessionMirrorAttention(wake: PendingWake): void {
  clearTimeout(wake.expiry)
  pending.delete(wake)
}

function holdPending(waker: SessionMirrorWaker): void {
  if (!getWindowParkVisible()) {
    for (const wake of pending) {
      const holdMs = remaining(wake)
      if (holdMs > 0) {
        waker(wake.environmentId, holdMs)
      }
    }
  }
}

export function trackSessionMirrorVisibility(): () => void {
  const unsubscribe = subscribeWindowParkVisibility(() => wakers.forEach(holdPending))
  return () => {
    unsubscribe()
    pending.forEach(acceptSessionMirrorAttention)
    clearSilentAttention()
    clearAttentionHostClocks()
  }
}

export function registerSessionMirrorAttentionWaker(waker: SessionMirrorWaker): () => void {
  wakers.add(waker)
  holdPending(waker)
  return () => {
    wakers.delete(waker)
  }
}

export function wakeSessionMirrorsForAgentAttention(
  environmentId: string,
  worktreeId: string,
  edge?: TerminalAgentAttentionEvent['edge']
): void {
  for (const waker of wakers) {
    waker(environmentId, ATTENTION_HOLD_MS)
  }
  if (edge && announceSilentAttention(environmentId, worktreeId, edge)) {
    return
  }
  const wake: PendingWake = {
    environmentId,
    worktreeId,
    edge,
    deadline: performance.now() + ATTENTION_HOLD_MS,
    generation: getRuntimeEnvironmentConnectionGeneration(environmentId),
    revision: getRuntimeEnvironmentRevision(environmentId),
    expiry: setTimeout(() => pending.delete(wake), ATTENTION_HOLD_MS)
  }
  pending.add(wake)
}

function isCurrentReceipt(frame: HostSessionMirrorPatchFrame): boolean {
  const { source, environmentId, worktreeId } = frame
  const latest = latestSessionTabsSnapshotByWorktree.get(
    sessionTabsFreshnessKey(environmentId, worktreeId)
  )
  return Boolean(
    source &&
    latest &&
    latest.publicationEpoch === source.publicationEpoch &&
    latest.snapshotVersion === source.snapshotVersion &&
    !sessionTabsFrameOtherOwner(useAppStore.getState(), environmentId, worktreeId)
  )
}

export function prepareSessionMirrorAttention(
  verdict: HostSessionMirrorPatchVerdict,
  mode: MirrorCompletionNotification
) {
  const bySource = new Map<RuntimeMobileSessionTabsResult, HostSessionMirrorPatchFrame>()
  for (const frame of verdict.frames) {
    if (frame.source && frame.decision.apply) {
      bySource.set(frame.source, frame)
      observeAttentionHostClock(frame)
    }
  }
  const matches = new Map<AgentStatusEntry, PendingWake[]>()
  const confirmations = new Map<AgentStatusEntry, PendingWake[]>()
  const committed: PendingWake[] = []
  for (const wake of pending) {
    if ((mode === 'replay' && !wake.edge) || remaining(wake) <= 0) {
      continue
    }
    const frame = verdict.frames.find(
      (frame) =>
        frame.environmentId === wake.environmentId &&
        frame.worktreeId === wake.worktreeId &&
        frame.expectedEnvironmentConnectionGeneration === wake.generation &&
        frame.expectedEnvironmentPairingRevision === wake.revision
    )
    if (!frame?.source) {
      continue
    }
    const row = attentionRow(frame.source, wake.edge)
    if (!row) {
      continue
    }
    if (frame.decision.apply) {
      const wakes = matches.get(row) ?? []
      wakes.push(wake)
      matches.set(row, wakes)
    }
    // An equal-version stream receipt can attest listAll without applying the inventory twice.
    if (
      !wake.edge &&
      mode !== 'bootstrap' &&
      (verdict.fullInventory
        ? verdict.fullInventory.authoritative && (frame.decision.apply || isCurrentReceipt(frame))
        : frame.decision.apply) &&
      isFreshLegacyAttention(wake.environmentId, row)
    ) {
      const wakes = confirmations.get(row) ?? []
      wakes.push(wake)
      confirmations.set(row, wakes)
    }
  }

  function matchTransition(row: AgentStatusEntry, knownPane: boolean): boolean {
    const wakes = matches.get(row)
    if (!wakes) {
      return false
    }
    const eligible = knownPane
      ? wakes
      : wakes.filter(
          (wake) =>
            wake.edge || (mode !== 'bootstrap' && isFreshLegacyAttention(wake.environmentId, row))
        )
    committed.push(...eligible)
    return eligible.length > 0
  }

  function commit(): void {
    committed.forEach(acceptSessionMirrorAttention)
    for (const [row, wakes] of confirmations) {
      const wake = wakes.find((wake) => pending.has(wake) && remaining(wake) > 0)
      const at = attentionStamp(row)
      if (
        wake &&
        at !== undefined &&
        announceSilentAttention(
          wake.environmentId,
          wake.worktreeId,
          {
            paneKey: row.paneKey,
            phase: row.state === 'done' ? 'done' : 'needs-you',
            at
          },
          true
        )
      ) {
        wakes.forEach(acceptSessionMirrorAttention)
      }
    }
  }
  return { matchTransition, bySource, commit }
}
