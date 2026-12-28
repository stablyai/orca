import { RESUMABLE_TUI_AGENTS } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { pickPaneRowFacets } from '#shared/program-status/user-attention'
import type { AppState } from '@/store/types'
import type {
  AgentProgramStatusUpdate,
  AgentProviderSessionUpdate
} from '@/store/slices/agent-status/contracts/agent-status-contract'
import type {
  AgentStatusApplyResult,
  AgentStatusBatchContext,
  PendingAgentStatusEvent
} from '@/hooks/ipc-events/agent-status/agent-status-bridge-types'

// Events that patch one aspect of an already-routed row; they never create, re-time or notify one.

type ProgramStatusFields = Pick<AgentProgramStatusUpdate, 'programStatus' | 'userAttention'>

/** Carry a facet tick for a not-yet-routable pane on its pending state rows. */
export function foldProgramStatusIntoPendingRows(
  pendingAgentStatusEvents: PendingAgentStatusEvent[],
  paneKey: string,
  { programStatus, userAttention }: ProgramStatusFields
): void {
  for (const pending of pendingAgentStatusEvents) {
    if (pending.data.paneKey === paneKey && pending.data.programStatusOnly !== true) {
      if (userAttention?.at !== pending.data.userAttention?.at) {
        pending.askedWhilePending = userAttention ? true : undefined
      }
      const { programStatus: _staleFacet, userAttention: _staleAttention, ...rest } = pending.data
      pending.data = {
        ...rest,
        ...pickPaneRowFacets({
          programStatus: programStatus ?? undefined,
          userAttention: userAttention ?? undefined
        })
      }
    }
  }
}

export function applyProgramStatusOnlyUpdate(
  store: AppState,
  batch: AgentStatusBatchContext | undefined,
  paneKey: string,
  fields: ProgramStatusFields,
  announce: () => void
): AgentStatusApplyResult {
  if (batch) {
    if (!batch.transaction.apply({ kind: 'programStatus', paneKey, ...fields })) {
      return 'dropped'
    }
    batch.notificationEffects.push(announce)
    return 'applied'
  }
  if (!store.setAgentProgramStatus(paneKey, fields.programStatus, fields.userAttention)) {
    return 'dropped'
  }
  announce()
  return 'applied'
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
