import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalAgentAttentionEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import type { HostSessionMirrorPatchFrame } from '../hydration/mirror-settle'
import { attentionRow, ATTENTION_HOLD_MS } from '../snapshots/wake-attention-edge'

type SessionMirrorWaker = (environmentId: string, holdMs: number) => boolean
export type PendingWake = {
  environmentId: string
  worktreeId: string
  edge: TerminalAgentAttentionEvent['edge']
  deadline: number
  generation: number
  revision: number | undefined
  expiry: ReturnType<typeof setTimeout>
}

const wakers = new Set<SessionMirrorWaker>()
const pending = new Set<PendingWake>()

export function acceptSessionMirrorAttention(wake: PendingWake): void {
  clearTimeout(wake.expiry)
  pending.delete(wake)
}

function remaining(wake: PendingWake): number {
  if (
    wake.generation !== getRuntimeEnvironmentConnectionGeneration(wake.environmentId) ||
    wake.revision !== getRuntimeEnvironmentRevision(wake.environmentId)
  ) {
    return 0
  }
  return wake.deadline - performance.now()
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
    // Only a current stream's own inventory lets us rely on live updates from a workspace-only host.
    if (waker(environmentId, ATTENTION_HOLD_MS) && !edge && getWindowParkVisible()) {
      return
    }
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

// Bootstrap, the active workspace or the global stream can win the race to commit a row.
export function pendingSessionMirrorAttention(
  frames: readonly HostSessionMirrorPatchFrame[]
): Map<AgentStatusEntry, PendingWake[]> | undefined {
  if (!pending.size) {
    return
  }
  const matches = new Map<AgentStatusEntry, PendingWake[]>()
  for (const wake of pending) {
    const frame = frames.find(
      (frame) =>
        frame.decision.apply &&
        frame.environmentId === wake.environmentId &&
        frame.worktreeId === wake.worktreeId &&
        frame.expectedEnvironmentConnectionGeneration === wake.generation &&
        frame.expectedEnvironmentPairingRevision === wake.revision
    )
    if (frame?.source && remaining(wake) > 0) {
      const row = attentionRow(frame.source, wake.edge)
      if (row) {
        const matchesForRow = matches.get(row) ?? []
        matchesForRow.push(wake)
        matches.set(row, matchesForRow)
      }
    }
  }
  return matches
}
