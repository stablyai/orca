import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalAgentAttentionEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import type { HostSessionMirrorPatchFrame } from '../hydration/mirror-settle'
import { useAppStore } from '@/store/index'
import { observeAgentHookCompletionForNotification } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { makePaneKey, parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  attentionRow,
  ATTENTION_HOLD_MS,
  latestHostObservation,
  matchesAttentionEdge,
  mirrorNotificationPayload
} from '../snapshots/wake-attention-edge'

type SessionMirrorWaker = (environmentId: string, holdMs: number) => boolean
type AttentionFence = {
  environmentId: string
  worktreeId: string
  deadline: number
  generation: number
  revision: number | undefined
}
export type PendingWake = AttentionFence & {
  edge: TerminalAgentAttentionEvent['edge']
  bootstrapRow?: AgentStatusEntry
  expiry: ReturnType<typeof setTimeout>
}

const wakers = new Set<SessionMirrorWaker>()
const pending = new Set<PendingWake>()
let silent = new WeakMap<AgentStatusEntry, AttentionFence & { hostPaneKey: string }>()

// Key by the committed row so a replacement, retraction or close invalidates the evidence.
export function rememberSilentAttention(
  frame: HostSessionMirrorPatchFrame,
  rows: ReadonlyMap<AgentStatusEntry, AgentStatusEntry>
): void {
  const {
    source,
    environmentId,
    worktreeId,
    expectedEnvironmentConnectionGeneration: generation
  } = frame
  if (!source || generation === undefined) {
    return
  }
  const deadline = performance.now() + ATTENTION_HOLD_MS
  for (const tab of source.tabs) {
    if (tab.type === 'terminal' && tab.agentStatus) {
      const row = rows.get(tab.agentStatus)
      if (row?.worktreeId === worktreeId) {
        silent.set(row, {
          environmentId,
          worktreeId,
          generation,
          deadline,
          revision: frame.expectedEnvironmentPairingRevision,
          hostPaneKey: tab.agentStatus.paneKey
        })
      }
    }
  }
}

function announceSilentAttention(
  environmentId: string,
  worktreeId: string,
  edge: NonNullable<PendingWake['edge']>
): boolean {
  const pane = parsePaneKey(edge.paneKey)
  if (!pane) {
    return false
  }
  const paneKey = makePaneKey(toWebTerminalSurfaceTabId(pane.tabId), pane.leafId)
  const row = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
  const match = row && silent.get(row)
  if (
    !row ||
    !match ||
    match.environmentId !== environmentId ||
    match.worktreeId !== worktreeId ||
    match.hostPaneKey !== edge.paneKey ||
    remaining(match) <= 0 ||
    !matchesAttentionEdge(row, edge)
  ) {
    return false
  }
  silent.delete(row)
  observeAgentHookCompletionForNotification({
    paneKey,
    worktreeId,
    hostAttestedEdge: true,
    payload: mirrorNotificationPayload(row)
  })
  return true
}

export function acceptSessionMirrorAttention(wake: PendingWake): void {
  if (wake.bootstrapRow) {
    silent.delete(wake.bootstrapRow)
  }
  clearTimeout(wake.expiry)
  pending.delete(wake)
}

function remaining(wake: AttentionFence): number {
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
    silent = new WeakMap()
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

// Bootstrap, the active workspace or the global stream can win the race to commit a row.
export function pendingSessionMirrorAttention(
  frames: readonly HostSessionMirrorPatchFrame[],
  replay: boolean
): Map<AgentStatusEntry, PendingWake[]> | undefined {
  if (!pending.size) {
    return
  }
  const matches = new Map<AgentStatusEntry, PendingWake[]>()
  for (const wake of pending) {
    if (replay && !wake.edge) {
      continue
    }
    const frame = frames.find(
      (frame) =>
        frame.decision.apply &&
        frame.environmentId === wake.environmentId &&
        frame.worktreeId === wake.worktreeId &&
        frame.expectedEnvironmentConnectionGeneration === wake.generation &&
        frame.expectedEnvironmentPairingRevision === wake.revision
    )
    if (frame?.source && remaining(wake) > 0) {
      const row = attentionRow(
        frame.source,
        wake.edge,
        wake.edge ? 0 : latestHostObservation(frames, wake.environmentId)
      )
      if (row) {
        const matchesForRow = matches.get(row) ?? []
        matchesForRow.push(wake)
        matches.set(row, matchesForRow)
      }
    }
  }
  return matches
}
