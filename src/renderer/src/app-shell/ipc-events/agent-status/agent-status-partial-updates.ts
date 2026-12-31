import { RESUMABLE_TUI_AGENTS } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ProgramStatusFacet } from '../../../../../shared/program-status/facet'
import type { AppState } from '@/store/types'
import type {
  AgentProgramStatusUpdate,
  AgentProviderSessionUpdate,
  AgentWaitReasonUpdate
} from '@/store/slices/agent-status/contracts/agent-status-contract'
import type {
  AgentStatusApplyResult,
  AgentStatusBatchContext,
  PendingAgentStatusEvent
} from '@/hooks/ipc-events/agent-status/agent-status-bridge-types'

// Events that patch one aspect of an already-routed row; they never create, re-time or notify one.

export function isPartialOverlayEvent(data: AgentStatusIpcPayload): boolean {
  return data.programStatusOnly === true || data.waitReasonOnly === true
}

/** Carry a facet or wait-reason tick for a not-yet-routable pane on its pending state rows. */
export function foldPartialOverlayIntoPendingRows(
  pendingAgentStatusEvents: PendingAgentStatusEvent[],
  data: AgentStatusIpcPayload,
  programStatus: ProgramStatusFacet | null,
  waitReason: string | null
): void {
  for (const pending of pendingAgentStatusEvents) {
    if (pending.data.paneKey !== data.paneKey || isPartialOverlayEvent(pending.data)) {
      continue
    }
    if (data.programStatusOnly === true) {
      const { programStatus: _stale, ...rest } = pending.data
      pending.data = programStatus ? { ...rest, programStatus } : rest
    }
    if (data.waitReasonOnly === true) {
      const { waitReason: _stale, ...rest } = pending.data
      pending.data = waitReason ? { ...rest, waitReason } : rest
    }
  }
}

export function applyPartialOverlayUpdate(
  store: AppState,
  batch: AgentStatusBatchContext | undefined,
  paneKey: string,
  data: AgentStatusIpcPayload,
  programStatus: ProgramStatusFacet | null,
  waitReason: string | null
): AgentStatusApplyResult {
  if (data.waitReasonOnly === true) {
    const update: AgentWaitReasonUpdate = { kind: 'waitReason', paneKey, waitReason }
    const applied = batch
      ? batch.transaction.apply(update)
      : store.setAgentWaitReason(paneKey, waitReason)
    return applied ? 'applied' : 'dropped'
  }
  const update: AgentProgramStatusUpdate = { kind: 'programStatus', paneKey, programStatus }
  const applied = batch
    ? batch.transaction.apply(update)
    : store.setAgentProgramStatus(paneKey, programStatus)
  return applied ? 'applied' : 'dropped'
}

export function applyProviderSessionOnlyUpdate(args: {
  store: AppState
  batch: AgentStatusBatchContext | undefined
  data: AgentStatusIpcPayload
  paneKey: string
  routing: NonNullable<AgentProviderSessionUpdate['routing']>
}): AgentStatusApplyResult {
  const { store, batch, data, paneKey, routing } = args
  const agent = RESUMABLE_TUI_AGENTS.find((candidate) => candidate === data.agentType)
  // A tmux host's conversation outlives the pane, so its identity leaves no pane checkpoint.
  if (!data.providerSession || !agent || data.executionHost === 'shared') {
    return 'dropped'
  }
  const update: AgentProviderSessionUpdate = {
    kind: 'providerSession',
    paneKey,
    agent,
    providerSession: data.providerSession,
    timing: { updatedAt: data.receivedAt },
    routing,
    metadata:
      data.launchToken || data.launchConfig !== undefined
        ? {
            ...(data.launchToken ? { launchToken: data.launchToken } : {}),
            ...(data.launchConfig !== undefined ? { launchConfig: data.launchConfig } : {})
          }
        : undefined
  }
  if (batch) {
    return batch.transaction.apply(update) ? 'applied' : 'dropped'
  }
  store.recordAgentProviderSession(
    update.paneKey,
    update.agent,
    update.providerSession,
    update.timing,
    update.routing,
    update.metadata
  )
  return 'applied'
}
