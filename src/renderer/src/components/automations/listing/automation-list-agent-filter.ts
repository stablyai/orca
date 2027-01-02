import type { Automation } from '#shared/automations/automation-definition'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { isBotAgent } from '#shared/bot-types'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { customChatFoldedWordsMatch } from '@/components/agent/picker-catalog/custom-chat-picker'
import { getAgentCatalog, getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { searchAgentPickerEntries } from '@/lib/agent-catalog/agent-picker-search'
import {
  readHostStructuredAgents,
  type HostStructuredAgentsStatuses
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runsOnChatAgent } from '../authoring/automation-bot-runs-in-chat'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import type { AutomationListRow } from './automation-list-row-identity'

export type AutomationAgentFilterHostEntry = Pick<
  AutomationHostCatalogEntry,
  'stableKey' | 'stableRef'
> & {
  authorityLabel?: string
}

export type AutomationAgentFilterOption = {
  /** Filter key stored in `AutomationListFilter.agentIds` (bare for built-ins, host-qualified for custom agents). */
  id: Automation['agentId']
  /** Raw agent id for icon lookup. */
  agentId: Automation['agentId']
  /** Execution host owning this option's icon and custom-agent label lookup. */
  executionHostId: string
  label: string
}

export type AutomationAgentFilterScope = {
  selectedHostKeys?: readonly string[]
  legacyHostScopeKey?: string | null
  hostEntries?: readonly AutomationAgentFilterHostEntry[]
  selectedAgentIds?: readonly Automation['agentId'][]
  runtimeStatuses?: HostStructuredAgentsStatuses
}

/** Execution host that owns an automation list row's custom agent catalog. */
export function automationRowExecutionHostId(row: Pick<AutomationListRow, 'catalogRef'>): string {
  const authority = row.catalogRef?.authority
  return authority?.kind === 'runtime'
    ? toRuntimeExecutionHostId(authority.environmentId)
    : LOCAL_EXECUTION_HOST_ID
}

/** Host-qualifies custom agent filter keys while keeping built-in ids bare so built-ins match every host. */
export function automationAgentFilterKey(
  agentId: Automation['agentId'],
  executionHostId: string = LOCAL_EXECUTION_HOST_ID
): Automation['agentId'] {
  if (isTuiAgent(agentId)) {
    return agentId
  }
  const hostId = canonicalExecutionHostId(executionHostId) ?? LOCAL_EXECUTION_HOST_ID
  return `${hostId}|${agentId}`
}

export function parseAutomationAgentFilterKey(value: string): {
  agentId: Automation['agentId']
  executionHostId: string | null
} {
  const separatorIndex = value.indexOf('|')
  if (separatorIndex > 0) {
    const executionHostId = canonicalExecutionHostId(value.slice(0, separatorIndex))
    const agentId = value.slice(separatorIndex + 1)
    if (executionHostId && agentId) {
      return { agentId, executionHostId }
    }
  }
  return { agentId: value, executionHostId: null }
}

/** Matches built-in agent keys across all hosts and host-qualified custom agent keys only on their owning host. */
export function matchesAutomationAgentFilter(
  row: Pick<AutomationListRow, 'automation' | 'catalogRef'>,
  selectedAgentIds: readonly string[]
): boolean {
  if (selectedAgentIds.length === 0) {
    return true
  }
  if (runsOnChatAgent(row.automation)) {
    return false
  }
  const rowExecutionHostId = automationRowExecutionHostId(row)
  return selectedAgentIds.some((selected) => {
    const { agentId, executionHostId } = parseAutomationAgentFilterKey(selected)
    return (
      agentId === row.automation.agentId &&
      (executionHostId === null || executionHostId === rowExecutionHostId)
    )
  })
}

function entryExecutionHostId(entry: Pick<AutomationHostCatalogEntry, 'stableRef'>): string {
  const authority = entry.stableRef.authority
  return authority.kind === 'runtime'
    ? toRuntimeExecutionHostId(authority.environmentId)
    : LOCAL_EXECUTION_HOST_ID
}

function resolveAutomationFilterAuthorities(
  selectedHostKeys: readonly string[] | undefined,
  hostEntries: readonly AutomationAgentFilterHostEntry[] | undefined,
  legacyHostScopeKey?: string | null
): {
  scopeHostIds: string[]
  singleScopeHostId: string | null
  authorityLabels: ReadonlyMap<string, string>
} {
  const authorityLabels = new Map<string, string>()
  if (hostEntries?.length) {
    for (const entry of hostEntries) {
      const hostId = entryExecutionHostId(entry)
      if (entry.authorityLabel && !authorityLabels.has(hostId)) {
        authorityLabels.set(hostId, entry.authorityLabel)
      }
    }
  }

  const effectiveHostKeys = selectedHostKeys?.length
    ? selectedHostKeys
    : legacyHostScopeKey
      ? [legacyHostScopeKey]
      : []

  const scopeHostIds: string[] = []
  const seen = new Set<string>()
  const addHost = (hostId: string): void => {
    if (!seen.has(hostId)) {
      seen.add(hostId)
      scopeHostIds.push(hostId)
    }
  }

  if (effectiveHostKeys.length > 0) {
    if (hostEntries?.length) {
      for (const key of effectiveHostKeys) {
        const entry = hostEntries.find((candidate) => candidate.stableKey === key)
        if (entry) {
          addHost(entryExecutionHostId(entry))
        }
      }
    }
  } else if (hostEntries?.length) {
    for (const entry of hostEntries) {
      addHost(entryExecutionHostId(entry))
    }
  } else {
    addHost(LOCAL_EXECUTION_HOST_ID)
  }

  return {
    scopeHostIds,
    singleScopeHostId: scopeHostIds.length === 1 ? scopeHostIds[0] : null,
    authorityLabels
  }
}

function formatQualifiedCustomAgentLabel(
  baseLabel: string,
  executionHostId: string,
  singleScopeHostId: string | null,
  authorityLabels: ReadonlyMap<string, string>
): string {
  const hostSuffix =
    executionHostId !== singleScopeHostId ? authorityLabels.get(executionHostId) : undefined
  return hostSuffix ? `${baseLabel} · ${hostSuffix}` : baseLabel
}

/** Formats active Agent filter keys for the filter pill, preserving each custom agent's owning host label. */
export function formatAutomationAgentFilterValues(
  selectedAgentIds: readonly Automation['agentId'][],
  selectedHostKeys?: readonly string[],
  hostEntries?: readonly AutomationAgentFilterHostEntry[],
  options?: {
    legacyHostScopeKey?: string | null
    runtimeStatuses?: HostStructuredAgentsStatuses
  }
): string {
  const { singleScopeHostId, authorityLabels } = resolveAutomationFilterAuthorities(
    selectedHostKeys,
    hostEntries,
    options?.legacyHostScopeKey
  )
  const runtimeStatuses = options?.runtimeStatuses ?? readRuntimeStatuses()
  return selectedAgentIds
    .map((selected) => {
      const { agentId, executionHostId } = parseAutomationAgentFilterKey(selected)
      if (isTuiAgent(agentId)) {
        return getAgentLabel(agentId)
      }
      const resolvedHostId = executionHostId ?? singleScopeHostId ?? LOCAL_EXECUTION_HOST_ID
      const baseLabel = getAgentLabel(agentId, resolvedHostId, runtimeStatuses)
      return executionHostId
        ? formatQualifiedCustomAgentLabel(
            baseLabel,
            executionHostId,
            singleScopeHostId,
            authorityLabels
          )
        : baseLabel
    })
    .join(', ')
}

/** Lists built-in and host-scoped custom agents matching the query by displayed label, config name, host, or id. */
export function filterAutomationAgentOptions(
  customAgents: readonly { id: string; name: string }[],
  agentQuery: string,
  scope: AutomationAgentFilterScope = {}
): AutomationAgentFilterOption[] {
  const { scopeHostIds, singleScopeHostId, authorityLabels } = resolveAutomationFilterAuthorities(
    scope.selectedHostKeys,
    scope.hostEntries,
    scope.legacyHostScopeKey
  )
  const builtIn: AutomationAgentFilterOption[] = searchAgentPickerEntries(
    getAgentCatalog(),
    agentQuery
  ).map((entry) => ({
    id: entry.id,
    agentId: entry.id,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    label: entry.label
  }))

  const runtimeStatuses = scope.runtimeStatuses ?? readRuntimeStatuses()
  const customKeysInScope = new Set<string>()
  const customOptions: AutomationAgentFilterOption[] = []

  for (const executionHostId of scopeHostIds) {
    if (parseExecutionHostId(executionHostId)?.kind === 'runtime') {
      const hostAgents = readHostStructuredAgents(executionHostId, runtimeStatuses) ?? []
      for (const row of hostAgents) {
        if (isTuiAgent(row.agent) || !isBotAgent(row.agent)) {
          continue
        }
        const key = automationAgentFilterKey(row.agent, executionHostId)
        if (customKeysInScope.has(key)) {
          continue
        }
        customKeysInScope.add(key)
        const baseLabel = getAgentLabel(row.agent, executionHostId, runtimeStatuses)
        const label = formatQualifiedCustomAgentLabel(
          baseLabel,
          executionHostId,
          singleScopeHostId,
          authorityLabels
        )
        if (
          customChatFoldedWordsMatch(`${label} ${row.displayName ?? ''} ${row.agent}`, agentQuery)
        ) {
          customOptions.push({ id: key, agentId: row.agent, executionHostId, label })
        }
      }
      continue
    }

    for (const { id, name } of customAgents) {
      if (isTuiAgent(id) || !isBotAgent(id)) {
        continue
      }
      const key = automationAgentFilterKey(id, LOCAL_EXECUTION_HOST_ID)
      if (customKeysInScope.has(key)) {
        continue
      }
      customKeysInScope.add(key)
      const baseLabel = getAgentLabel(id, LOCAL_EXECUTION_HOST_ID, runtimeStatuses)
      const label = formatQualifiedCustomAgentLabel(
        baseLabel,
        LOCAL_EXECUTION_HOST_ID,
        singleScopeHostId,
        authorityLabels
      )
      if (customChatFoldedWordsMatch(`${label} ${name} ${id}`, agentQuery)) {
        customOptions.push({
          id: key,
          agentId: id,
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          label
        })
      }
    }
  }

  // Keep selected out-of-scope or disconnected custom agents visible so users can still uncheck them.
  for (const selected of scope.selectedAgentIds ?? []) {
    const { agentId, executionHostId } = parseAutomationAgentFilterKey(selected)
    if (isTuiAgent(agentId)) {
      continue
    }
    const canonicalKey = executionHostId
      ? automationAgentFilterKey(agentId, executionHostId)
      : selected
    if (customKeysInScope.has(canonicalKey)) {
      continue
    }
    customKeysInScope.add(canonicalKey)
    const resolvedHostId = executionHostId ?? singleScopeHostId ?? LOCAL_EXECUTION_HOST_ID
    const baseLabel = getAgentLabel(agentId, resolvedHostId, runtimeStatuses)
    const label = executionHostId
      ? formatQualifiedCustomAgentLabel(
          baseLabel,
          executionHostId,
          singleScopeHostId,
          authorityLabels
        )
      : baseLabel
    if (customChatFoldedWordsMatch(`${label} ${agentId}`, agentQuery)) {
      customOptions.push({ id: selected, agentId, executionHostId: resolvedHostId, label })
    }
  }

  return [...builtIn, ...customOptions]
}
