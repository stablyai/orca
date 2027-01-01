import type { AgentUsageLimits } from '../../runtime/agent-session/agent-usage-limits-contract'
import type { EnrichedAgentHookEventPayload } from '../server/rows/status-row-types'
import { toAgentStatusIpcPayload } from '../server/rows/status-ipc-payload'
import type { AgentStatusState } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentAwakeStatus } from '../../power/agent-awake-status-lease'
import type { PaneAgentsPart } from '../../runtime/agent-session/status/pane-agents-part'
import type { TerminalLaunches } from '../../runtime/terminal/launch/terminal-launches-contract'
import {
  ownerWindowShowsAgentPane,
  type OwnerWindowAgentStatusRuntime
} from './owner-window-agent-status'

export type AgentStatusWindowPushRuntime = OwnerWindowAgentStatusRuntime & {
  parts: {
    agents: Pick<
      PaneAgentsPart,
      'getAgentStatusOrchestrationContextForPaneKey' | 'getAgentStatusTerminalHandleForPaneKey'
    >
    usageLimits: Pick<AgentUsageLimits, 'terminalUsageLimit'>
    launches: Pick<TerminalLaunches, 'getLaunchStatementForPaneKey'>
  }
}

export type AgentStatusWindowPush = {
  kind: 'structured' | 'providerSessionOnly' | 'live'
  paneKey?: string
  tabId?: string
  worktreeId?: string
  connectionId: string | null
  statusEvent: Record<string, unknown>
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
  const common = { tabId, worktreeId, connectionId }
  if (row.structuredHost) {
    return row.providerSessionOnly || !worktreeId
      ? null
      : {
          kind: 'structured',
          paneKey,
          ...common,
          statusEvent: {
            ...payload,
            paneKey,
            ...(row.restoredUnconfirmed && { restoredUnconfirmed: true }),
            ...(row.programStatusOnly === true && { programStatusOnly: true }),
            ...(row.identityOnly === true && { identityOnly: true })
          }
        }
  }
  const launchConfig = runtime?.parts.launches.getLaunchStatementForPaneKey(paneKey, {
    agentType: payload.agentType,
    harness: payload.harness,
    launchToken: row.launchToken,
    providerSession: row.providerSession
  })
  const base = toAgentStatusIpcPayload(row)
  if (row.providerSessionOnly) {
    return row.agentPresence?.ended
      ? null
      : {
          kind: 'providerSessionOnly',
          ...common,
          statusEvent: {
            ...base,
            ...(launchConfig !== undefined && { launchConfig }),
            providerSessionOnly: true
          }
        }
  }
  const orchestration = runtime?.parts.agents.getAgentStatusOrchestrationContextForPaneKey(paneKey)
  const terminalHandle = runtime?.parts.agents.getAgentStatusTerminalHandleForPaneKey(paneKey)
  const paneOwner =
    row.agentPresence?.session && !row.agentPresence.ended
      ? { agent: row.agentPresence.agent, session: row.agentPresence.session }
      : undefined
  return {
    kind: 'live',
    worktreeId,
    connectionId,
    statusEvent: {
      ...(runtime?.parts.usageLimits.terminalUsageLimit.withLimitSwitch(base) ?? base),
      ...(row.authorityRestartId &&
        row.isReplay !== true && { authorityRestartId: row.authorityRestartId }),
      ...(launchConfig !== undefined && { launchConfig }),
      ...(terminalHandle && { terminalHandle }),
      ...(orchestration && { orchestration }),
      ...(row.programStatusOnly === true && { programStatusOnly: true }),
      ...(paneOwner && { paneOwner }),
      ...(row.isReplay === true && { isReplay: true })
    },
    ...(row.programStatusOnly !== true &&
      row.identityOnly !== true && {
        recordBreadcrumb: { agentType: payload.agentType ?? 'unknown', state: payload.state }
      })
  }
}
