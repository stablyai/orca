import type { EnrichedAgentHookEventPayload } from '../server/server-types'
import { toAgentStatusIpcPayload } from '../server/server-status-identity'
import type { AgentStatusState } from '../../../shared/agent-status/contracts/agent-status-types'
import type { ProgramStatusFacet } from '../../../shared/program-status/facet'
import type { AgentAwakeStatus } from '../../power/agent-awake-status-lease'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  ownerWindowShowsAgentPane,
  type OwnerWindowAgentStatusRuntime
} from './owner-window-agent-status'

export type AgentStatusWindowPushRuntime = Partial<
  Pick<
    OrcaRuntimeService,
    | 'getLaunchStatementForPaneKey'
    | 'getAgentStatusOrchestrationContextForPaneKey'
    | 'getAgentStatusTerminalHandleForPaneKey'
  > &
    OwnerWindowAgentStatusRuntime
>

export type AgentStatusWindowPush = {
  kind: 'structured' | 'providerSessionOnly' | 'live'
  paneKey?: string
  tabId?: string
  worktreeId?: string
  connectionId: string | null
  statusEvent: Record<string, unknown>
  syntheticTitle?: {
    paneKey: string
    payload: EnrichedAgentHookEventPayload['payload']
    programStatus?: ProgramStatusFacet | null
  }
  recordBreadcrumb?: { agentType: string; state: AgentStatusState }
}

export type AgentAwakeLeaseHostMessage =
  | { op: 'update'; paneKey: string; status?: AgentAwakeStatus }
  | { op: 'freshness'; status: AgentAwakeStatus }

/** Electron-free projection of a hook row into the window-delivery envelope shared by main and backend. */
export function buildAgentStatusWindowPush(
  row: EnrichedAgentHookEventPayload,
  runtime: AgentStatusWindowPushRuntime | null | undefined
): AgentStatusWindowPush | null {
  const { paneKey, tabId, worktreeId, connectionId, payload } = row
  if (!ownerWindowShowsAgentPane(runtime, { paneKey, worktreeId })) {
    return null
  }
  if (row.structuredHost) {
    if (row.providerSessionOnly || !worktreeId) {
      return null
    }
    return {
      kind: 'structured',
      paneKey,
      tabId,
      worktreeId,
      connectionId,
      statusEvent: {
        ...payload,
        paneKey,
        ...(row.restoredUnconfirmed && { restoredUnconfirmed: true }),
        ...(row.programStatusOnly === true && { programStatusOnly: true }),
        ...(row.identityOnly === true && { identityOnly: true })
      }
    }
  }
  const launchConfig = runtime?.getLaunchStatementForPaneKey?.(paneKey, payload.agentType)
  const base = toAgentStatusIpcPayload(row)
  if (row.providerSessionOnly) {
    if (row.agentPresence?.ended) {
      return null
    }
    return {
      kind: 'providerSessionOnly',
      tabId,
      worktreeId,
      connectionId,
      statusEvent: {
        ...base,
        ...(launchConfig !== undefined && { launchConfig }),
        providerSessionOnly: true
      }
    }
  }
  const orchestration = runtime?.getAgentStatusOrchestrationContextForPaneKey?.(paneKey)
  const terminalHandle = runtime?.getAgentStatusTerminalHandleForPaneKey?.(paneKey)
  return {
    kind: 'live',
    worktreeId,
    connectionId,
    statusEvent: {
      ...base,
      ...(row.authorityRestartId &&
        row.isReplay !== true && { authorityRestartId: row.authorityRestartId }),
      ...(launchConfig !== undefined && { launchConfig }),
      ...(terminalHandle && { terminalHandle }),
      ...(orchestration && { orchestration }),
      ...(row.programStatusOnly === true && { programStatusOnly: true }),
      ...(row.agentPresence?.session &&
        !row.agentPresence.ended && {
          paneOwner: { agent: row.agentPresence.agent, session: row.agentPresence.session }
        }),
      ...(row.isReplay === true && { isReplay: true })
    },
    syntheticTitle: { paneKey, payload, programStatus: row.programStatus },
    ...(row.programStatusOnly !== true &&
      row.identityOnly !== true && {
        recordBreadcrumb: { agentType: payload.agentType ?? 'unknown', state: payload.state }
      })
  }
}
