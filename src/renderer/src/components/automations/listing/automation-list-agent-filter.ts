import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { isBotAgent } from '#shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { customChatFoldedWordsMatch } from '@/components/agent/picker-catalog/custom-chat-picker'
import { getAgentCatalog, getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { searchAgentPickerEntries } from '@/lib/agent-catalog/agent-picker-search'
import { readHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import type { AutomationListRow } from './automation-list-row-identity'
import type { AutomationListFilter } from './automation-list-view'

/** Execution host that owns an automation list row's custom agent catalog. */
export function automationRowExecutionHostId(row: Pick<AutomationListRow, 'catalogRef'>): string {
  const authority = row.catalogRef?.authority
  return authority?.kind === 'runtime'
    ? toRuntimeExecutionHostId(authority.environmentId)
    : LOCAL_EXECUTION_HOST_ID
}

/** Execution host for the Automations Agent filter: a single selected paired runtime host, else local. */
export function automationFilterExecutionHostId(
  selectedHostKeys: readonly string[] | undefined,
  hostEntries: readonly Pick<AutomationHostCatalogEntry, 'stableKey' | 'stableRef'>[] | undefined
): string {
  if (!selectedHostKeys?.length || !hostEntries?.length) {
    return LOCAL_EXECUTION_HOST_ID
  }
  let runtimeEnvId: string | null = null
  for (const key of selectedHostKeys) {
    const authority = hostEntries.find((entry) => entry.stableKey === key)?.stableRef.authority
    if (authority?.kind !== 'runtime') {
      return LOCAL_EXECUTION_HOST_ID
    }
    if (runtimeEnvId !== null && runtimeEnvId !== authority.environmentId) {
      return LOCAL_EXECUTION_HOST_ID
    }
    runtimeEnvId = authority.environmentId
  }
  return runtimeEnvId ? toRuntimeExecutionHostId(runtimeEnvId) : LOCAL_EXECUTION_HOST_ID
}

/** Lists built-in and host-scoped custom agents matching the query by displayed label, config name, or id. */
export function filterAutomationAgentOptions(
  customAgents: readonly { id: string; name: string }[],
  agentQuery: string,
  executionHostId: string = LOCAL_EXECUTION_HOST_ID
): { id: AutomationListFilter['agentIds'][number]; label: string }[] {
  const builtIn = searchAgentPickerEntries(getAgentCatalog(), agentQuery)
  if (parseExecutionHostId(executionHostId)?.kind === 'runtime') {
    const hostAgents = readHostStructuredAgents(executionHostId, readRuntimeStatuses()) ?? []
    const pairedCustom = hostAgents.flatMap((row) => {
      if (isTuiAgent(row.agent) || !isBotAgent(row.agent)) {
        return []
      }
      const label = getAgentLabel(row.agent, executionHostId)
      return customChatFoldedWordsMatch(
        `${label} ${row.displayName ?? ''} ${row.agent}`,
        agentQuery
      )
        ? [{ id: row.agent, label }]
        : []
    })
    return [...builtIn, ...pairedCustom]
  }
  return [
    ...builtIn,
    ...customAgents.flatMap(({ id, name }) => {
      if (!isBotAgent(id)) {
        return []
      }
      const label = getAgentLabel(id, executionHostId)
      return customChatFoldedWordsMatch(`${label} ${name} ${id}`, agentQuery) ? [{ id, label }] : []
    })
  ]
}
