import { isBotAgent } from '../../../../shared/bot-types'
import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionAdapter } from './structured-agent-session-adapter'
import type { StructuredAgentRegistry } from './structured-agent-registry'
import { agentPinsAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

export function adapterSupportsCreate(
  adapter: StructuredAgentSessionAdapter,
  location: AgentSessionExecutionLocation,
  agent: string
): boolean {
  if (adapter.supportsCreate) {
    return adapter.supportsCreate(location, agent)
  }
  // Legacy single-agent adapters may refuse only location; absent support still fails closed.
  return adapter.supportsLocation?.(location) ?? false
}

type HostSupport = {
  adapter: StructuredAgentSessionAdapter
  agents: Pick<StructuredAgentRegistry, 'definition'>
  isBotHome?: (workspaceId: string) => boolean
}

function supportsLaunch(
  deps: HostSupport,
  location: AgentSessionExecutionLocation,
  agent: string
): boolean {
  if (!isBotAgent(agent) && deps.isBotHome?.(location.workspaceId)) {
    return false
  }
  const { adapter } = deps
  // Legacy adapters may only declare support at spawn time.
  if (!adapter.supportsCreate && !adapter.supportsLocation) {
    return true
  }
  return adapterSupportsCreate(adapter, location, agent)
}

export function hostCanCreateChat(
  deps: HostSupport,
  location: AgentSessionExecutionLocation,
  agent: string
): boolean {
  return deps.agents.definition(agent) !== null && supportsLaunch(deps, location, agent)
}

/** Admit registered agents with compatible pinned accounts/handle transports; unsupported chats stay readable. */
export function agentDrivesSession(
  agents: Pick<StructuredAgentRegistry, 'definition'>,
  session: Pick<AgentSessionRecord, 'provider' | 'accountHome' | 'providerHandleChain'>
): boolean {
  const definition = agents.definition(session.provider)
  return (
    definition !== null &&
    agentPinsAccountHome(definition, session.accountHome) &&
    session.providerHandleChain.every(
      ({ handle }) =>
        handle.transport === definition.handleTransport && handle.agent === definition.agent
    )
  )
}

/** Share launch support checks with restart/retry offers; stored history needs no adapter. */
export function hostCanStartRecord(deps: HostSupport, record: AgentSessionRecord): boolean {
  return (
    supportsLaunch(deps, record.location, record.provider) &&
    agentDrivesSession(deps.agents, record)
  )
}

/** Include saved chats whose agents are no longer registered when bounding client audiences. */
export function knownAgentIds(deps: {
  agents: Pick<StructuredAgentRegistry, 'definitions'>
  store: { listConversations: () => readonly Pick<AgentSessionRecord, 'provider'>[] }
}): readonly string[] {
  return [
    ...new Set([
      ...deps.agents.definitions().map(({ agent }) => agent),
      ...deps.store.listConversations().map(({ provider }) => provider)
    ])
  ]
}
