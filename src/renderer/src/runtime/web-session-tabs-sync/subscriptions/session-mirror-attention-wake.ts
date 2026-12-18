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
  isFreshHostAttention,
  isStaleMirrorCompletion,
  observeAttentionHostClock
} from '../snapshots/attention-host-clock'
import { useAppStore } from '@/store/index'
import {
  newestDistinctAttentionRows,
  matchesAttentionEdge,
  ATTENTION_HOLD_MS,
  attentionStamp,
  type MirrorCompletionNotification
} from '../snapshots/wake-attention-edge'
import {
  findSilentAttention,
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
  const announce = edge && findSilentAttention(environmentId, worktreeId, edge)
  if (announce) {
    announce()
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
  type FrameWakes = {
    exact: PendingWake[]
    legacy: PendingWake[]
    candidates: Map<AgentStatusEntry, (() => void) | undefined>
  }
  const wakes = new Map<HostSessionMirrorPatchFrame, FrameWakes>()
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
    let group = wakes.get(frame)
    if (!group) {
      group = { exact: [], legacy: [], candidates: new Map() }
      wakes.set(frame, group)
    }
    if (wake.edge) {
      group.exact.push(wake)
    } else {
      group.legacy.push(wake)
    }
  }

  const matches = new Map<AgentStatusEntry, 'exact' | 'implicit' | 'stale'>()
  const consumed = new Set<PendingWake>()
  function record(
    frame: HostSessionMirrorPatchFrame,
    row: AgentStatusEntry,
    knownPane: boolean,
    transition: boolean,
    turnCompletedAt?: number
  ): void {
    const group = transition ? wakes.get(frame) : undefined
    for (const wake of group?.exact ?? []) {
      if (wake.edge?.paneKey === row.paneKey && matchesAttentionEdge(row, wake.edge)) {
        consumed.add(wake)
        matches.set(row, 'exact')
      }
    }
    if (matches.has(row)) {
      return
    }
    if (isStaleMirrorCompletion(frame.environmentId, row, turnCompletedAt)) {
      matches.set(row, 'stale')
      return
    }
    if (!transition) {
      return
    }
    const legacy = group?.legacy.length && (knownPane || mode !== 'bootstrap')
    if (!legacy && mode !== 'background-update' && getWindowParkVisible()) {
      return
    }
    if (!isFreshHostAttention(frame.environmentId, row, knownPane)) {
      matches.set(row, 'stale')
      return
    }
    if (mode === 'background-update' && knownPane) {
      matches.set(row, 'implicit')
    }
    if (legacy) {
      group.candidates.set(row, undefined)
    }
  }

  function commit() {
    for (const [frame, { legacy, candidates }] of wakes) {
      if (!legacy.length || !frame.source) {
        continue
      }
      // An equal-version receipt can confirm a silent listAll row without applying it twice.
      if (
        mode !== 'bootstrap' &&
        (verdict.fullInventory
          ? verdict.fullInventory.authoritative && (frame.decision.apply || isCurrentReceipt(frame))
          : frame.decision.apply)
      ) {
        for (const surface of frame.source.tabs) {
          const row = surface.type === 'terminal' && surface.agentStatus
          if (!row || row.restoredUnconfirmed || matches.has(row) || candidates.has(row)) {
            continue
          }
          const at = attentionStamp(row)
          if (
            at === undefined ||
            !isFreshHostAttention(frame.environmentId, row) ||
            isStaleMirrorCompletion(frame.environmentId, row, surface.turnCompletedAt)
          ) {
            continue
          }
          const announce = findSilentAttention(
            frame.environmentId,
            frame.worktreeId,
            { paneKey: row.paneKey, phase: row.state === 'done' ? 'done' : 'needs-you', at },
            true
          )
          if (announce) {
            candidates.set(row, announce)
          }
        }
      }
      const rows = newestDistinctAttentionRows(candidates.keys())
      for (const [index, wake] of legacy.entries()) {
        const row = rows[index]
        if (!row) {
          break
        }
        consumed.add(wake)
        matches.set(row, 'implicit')
        candidates.get(row)?.()
      }
    }
    consumed.forEach(acceptSessionMirrorAttention)
    return matches
  }
  return { record, bySource, commit }
}
