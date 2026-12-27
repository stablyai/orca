import { createDraftOverlay } from '../../../status-transaction/draft-overlay'
import { createPromptCacheTimerBatchTracker } from '../../../terminals/prompt-cache-timer'
import type { GeneratedTabTitleUpdate } from '../../../terminals/tabs/presentation/terminal-tab-title-batch'
import type { AppState } from '../../../types'
import type { AgentStatusBatchUpdate } from '../contracts/agent-status-contract'
import type { AgentStatusSlice } from '../contracts/agent-status-slice-contract'

export type AgentStatusBatch = {
  state: AppState
  paneKeys: Set<string>
  touchedKeys: Set<keyof AppState>
  timers: ReturnType<typeof createPromptCacheTimerBatchTracker>
  effects: (() => void)[]
  titles: GeneratedTabTitleUpdate[]
  freshness: boolean
}

export function createAgentStatusBatch(initialState: AppState): AgentStatusBatch {
  return {
    state: createDraftOverlay(initialState, Object.create(null)),
    paneKeys: new Set<string>(),
    touchedKeys: new Set<keyof AppState>(),
    timers: createPromptCacheTimerBatchTracker(initialState.agentStatusByPaneKey),
    effects: [],
    titles: [],
    freshness: false
  }
}

export function applyAgentStatusBatchUpdate(
  actions: Pick<
    AgentStatusSlice,
    'setAgentStatus' | 'recordAgentProviderSession' | 'setAgentProgramStatus'
  >,
  update: AgentStatusBatchUpdate
): void {
  if (update.kind === 'providerSession') {
    actions.recordAgentProviderSession(
      update.paneKey,
      update.agent,
      update.providerSession,
      update.timing,
      update.routing,
      update.metadata
    )
  } else if (update.kind === 'programStatus') {
    actions.setAgentProgramStatus(update.paneKey, update.programStatus)
  } else {
    actions.setAgentStatus(
      update.paneKey,
      update.payload,
      update.terminalTitle,
      update.timing,
      update.routing,
      update.metadata
    )
  }
}

export function stageAgentStatusUpdate(
  active: AgentStatusBatch,
  nextState: AppState | Partial<AppState>,
  callPaneKeys: ReadonlySet<string>
): void {
  const reconciled = active.timers(nextState, active.state, callPaneKeys)
  for (const paneKey of callPaneKeys) {
    active.paneKeys.add(paneKey)
  }
  for (const key in reconciled) {
    if (Object.hasOwn(reconciled, key)) {
      active.touchedKeys.add(key as keyof AppState)
    }
  }
  Object.assign(active.state, reconciled)
}

export function buildAgentStatusBatchPatch(
  initialState: AppState,
  nextState: AppState,
  touchedKeys: ReadonlySet<keyof AppState>
): Partial<AppState> {
  const patch: Record<string, unknown> = {}
  // Untouched slices cannot differ, so the patch stays proportional to what the fold actually wrote.
  for (const key of touchedKeys) {
    if (!Object.is(nextState[key], initialState[key])) {
      patch[key as string] = nextState[key]
    }
  }
  return patch as Partial<AppState>
}
