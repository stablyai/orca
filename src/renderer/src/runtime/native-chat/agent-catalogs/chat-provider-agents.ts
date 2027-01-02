import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { launchSettingsAgent } from '#shared/agent-launch/cloud/cloud-chat-agent'
import type { AgentSessionRegisteredAgent } from '#shared/agent-session/agent-discovery/agent-session-registered-agents'
import {
  hostStructuredAgentsVersion,
  readHostStructuredAgents,
  subscribeHostStructuredAgents,
  type HostStructuredAgentsStatuses
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'

const BUILT_IN_CHAT_AGENTS: readonly TuiAgent[] = ['claude', 'codex']

/** Claude and Codex, which every chat host runs, then the other agents a host registered for chat. */
export function chatProviderAgents(
  executionHostId: string,
  statuses: HostStructuredAgentsStatuses
): TuiAgent[] {
  const registered = readHostStructuredAgents(executionHostId, statuses) ?? []
  return [
    ...new Set([
      ...BUILT_IN_CHAT_AGENTS,
      ...registered.map((row) => row.agent).filter((agent) => isTuiAgent(agent))
    ])
  ]
}

/** A cloud chat's provider is no agent of its own: its local agent's row covers it. */
const isListedElsewhere = (agent: string): boolean => isTuiAgent(launchSettingsAgent(agent))

/** Host-registered custom ACP agents (non-built-in structured chat providers). */
function customChatProviderAgents(
  executionHostId: string,
  statuses: HostStructuredAgentsStatuses
): readonly AgentSessionRegisteredAgent[] {
  return (readHostStructuredAgents(executionHostId, statuses) ?? []).filter(
    (row) => row.custom === true || !isListedElsewhere(row.agent)
  )
}

/** Deduplicated custom ACP menu entries combining registered catalog metadata and availability roster. */
export function customChatMenuAgents(
  executionHostId: string,
  statuses: HostStructuredAgentsStatuses,
  roster: readonly string[] | undefined
): { agent: string; displayName?: string }[] {
  const registered = customChatProviderAgents(executionHostId, statuses)
  const seen = new Set<string>()
  const rows: { agent: string; displayName?: string }[] = []
  for (const entry of registered) {
    if (!seen.has(entry.agent)) {
      seen.add(entry.agent)
      rows.push({
        agent: entry.agent,
        ...(entry.displayName ? { displayName: entry.displayName } : {})
      })
    }
  }
  for (const agent of roster ?? []) {
    if (!isListedElsewhere(agent) && !seen.has(agent)) {
      seen.add(agent)
      rows.push({ agent })
    }
  }
  return rows
}

/** Built-in TUI agents eligible for Chat UI rows across local/host catalogs and settings preferences. */
export function resolveMenuChatAgents(args: {
  local: boolean
  executionHostId: string
  localExecutionHostId: string
  statuses: HostStructuredAgentsStatuses
  roster: readonly string[] | undefined
  preferred: readonly TuiAgent[]
}): TuiAgent[] {
  const localCatalog =
    args.local && args.roster
      ? args.roster
      : readHostStructuredAgents(args.localExecutionHostId, args.statuses)?.map(
          ({ agent }) => agent
        )
  const hostCatalog =
    args.roster ??
    readHostStructuredAgents(args.executionHostId, args.statuses)?.map(({ agent }) => agent)
  return [
    ...new Set([
      ...BUILT_IN_CHAT_AGENTS,
      ...(localCatalog ?? []),
      ...(hostCatalog ?? []),
      ...args.preferred
    ])
  ].filter(isTuiAgent)
}

/** The chat agents whose chat runs a program Orca downloads on that host, apart from their CLI. */
export function managedRuntimeChatAgents(
  executionHostId: string,
  statuses: HostStructuredAgentsStatuses
): Set<string> {
  return new Set(
    readHostStructuredAgents(executionHostId, statuses)
      ?.filter((row) => row.managedRuntime)
      .map((row) => row.agent)
  )
}

export function useHostStructuredAgentsVersion(): number {
  return useAppViewExternalStore(
    subscribeHostStructuredAgents,
    hostStructuredAgentsVersion,
    hostStructuredAgentsVersion
  )
}
