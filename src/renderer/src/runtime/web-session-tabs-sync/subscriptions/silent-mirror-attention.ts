import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalAgentAttentionEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store/index'
import { observeAgentHookCompletionForNotification } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { makePaneKey, parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type { HostSessionMirrorPatchFrame } from '../hydration/mirror-settle'
import {
  attentionStamp,
  ATTENTION_HOLD_MS,
  matchesAttentionEdge,
  mirrorNotificationPayload
} from '../snapshots/wake-attention-edge'

export type AttentionFence = {
  environmentId: string
  worktreeId: string
  deadline: number
  generation: number
  revision: number | undefined
}

export function remaining(wake: AttentionFence): number {
  if (
    wake.generation !== getRuntimeEnvironmentConnectionGeneration(wake.environmentId) ||
    wake.revision !== getRuntimeEnvironmentRevision(wake.environmentId)
  ) {
    return 0
  }
  return wake.deadline - performance.now()
}

type SilentAttention = AttentionFence & { hostPaneKey: string; bootstrap: boolean }
let silent = new WeakMap<AgentStatusEntry, SilentAttention>()

export function clearSilentAttention(): void {
  silent = new WeakMap()
}

// Retractions sever the chain. A metadata-only replacement inherits the original deadline.
export function retainedSilentAttention(
  frame: HostSessionMirrorPatchFrame | undefined,
  hostPaneKey: string,
  prior: AgentStatusEntry | undefined,
  row: AgentStatusEntry
): SilentAttention | undefined {
  const match = prior && silent.get(prior)
  if (
    match &&
    frame &&
    prior &&
    match.environmentId === frame.environmentId &&
    match.generation === frame.expectedEnvironmentConnectionGeneration &&
    match.revision === frame.expectedEnvironmentPairingRevision &&
    match.worktreeId === frame.worktreeId &&
    match.worktreeId === row.worktreeId &&
    match.hostPaneKey === hostPaneKey &&
    prior.connectionId === row.connectionId &&
    prior.state === row.state &&
    attentionStamp(prior) === attentionStamp(row) &&
    !row.restoredUnconfirmed
  ) {
    return match
  }
  return undefined
}

export function rememberSilentAttention(
  frame: HostSessionMirrorPatchFrame,
  hostPaneKey: string,
  row: AgentStatusEntry,
  bootstrap: boolean,
  retained?: SilentAttention
): void {
  const { environmentId, worktreeId, expectedEnvironmentConnectionGeneration: generation } = frame
  if (generation !== undefined && row.worktreeId === worktreeId) {
    silent.set(
      row,
      retained ?? {
        environmentId,
        worktreeId,
        generation,
        deadline: performance.now() + ATTENTION_HOLD_MS,
        revision: frame.expectedEnvironmentPairingRevision,
        hostPaneKey,
        bootstrap
      }
    )
  }
}

export function findSilentAttention(
  environmentId: string,
  worktreeId: string,
  edge: NonNullable<TerminalAgentAttentionEvent['edge']>,
  bootstrapOnly = false
): (() => void) | undefined {
  const pane = parsePaneKey(edge.paneKey)
  if (!pane) {
    return
  }
  const paneKey = makePaneKey(toWebTerminalSurfaceTabId(pane.tabId), pane.leafId)
  const row = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
  const match = row && silent.get(row)
  if (
    !row ||
    !match ||
    (bootstrapOnly && !match.bootstrap) ||
    match.environmentId !== environmentId ||
    match.worktreeId !== worktreeId ||
    match.hostPaneKey !== edge.paneKey ||
    remaining(match) <= 0 ||
    !matchesAttentionEdge(row, edge)
  ) {
    return
  }
  return () => {
    silent.delete(row)
    observeAgentHookCompletionForNotification({
      paneKey,
      worktreeId,
      hostAttestedEdge: true,
      // A workspace-only confirmation leaves the original deadline for one exact retry.
      onUnannouncedAttention: bootstrapOnly
        ? () => silent.set(row, { ...match, bootstrap: false })
        : undefined,
      payload: mirrorNotificationPayload(row)
    })
  }
}
