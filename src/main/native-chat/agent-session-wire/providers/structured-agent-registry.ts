// Reject capabilities without adapter implementations so declarations remain trustworthy.

import type { AgentSessionCapabilities } from '../../../../shared/agent-session/capabilities/agent-session-capabilities'
import type { StructuredAgentDefinition } from './structured-agent-definition'
import type { StructuredAgentSessionAdapter } from './structured-agent-session-adapter'

export type StructuredAgentRegistration = {
  definition: StructuredAgentDefinition
  adapter: StructuredAgentSessionAdapter
}

type AdapterMethod = keyof StructuredAgentSessionAdapter

/** Rewind may use provider recovery, a fork on next launch, or a fresh session (portable). */
function requiredAdapterMethods(
  capabilities: AgentSessionCapabilities,
  adapter: StructuredAgentSessionAdapter
): AdapterMethod[] {
  return [
    ...(capabilities.fork && capabilities.fork !== 'portable'
      ? (['copyConversation'] as const)
      : []),
    ...(capabilities.compact ? (['compact'] as const) : []),
    ...(capabilities.threadGoal ? (['changeThreadGoal'] as const) : []),
    ...(capabilities.rewind && !capabilities.portableRewind && !adapter.forkForRewind
      ? (['rewind', 'recoverRewind'] as const)
      : [])
  ]
}

export class StructuredAgentRegistry {
  private readonly byAgent: Map<string, StructuredAgentRegistration>
  private readonly builtInAgents: ReadonlySet<string>

  constructor(registrations: readonly StructuredAgentRegistration[]) {
    const byAgent = new Map<string, StructuredAgentRegistration>()
    for (const registration of registrations) {
      this.assertValidRegistration(registration)
      const { agent } = registration.definition
      if (byAgent.has(agent)) {
        throw new Error(`structured agent ${agent} is registered twice`)
      }
      byAgent.set(agent, registration)
    }
    this.byAgent = byAgent
    this.builtInAgents = new Set(byAgent.keys())
  }

  private assertValidRegistration(registration: StructuredAgentRegistration): void {
    const { agent, capabilities } = registration.definition
    const missing = requiredAdapterMethods(capabilities, registration.adapter).find(
      (method) => !registration.adapter[method]
    )
    if (missing) {
      throw new Error(
        `structured agent ${agent} declares a capability its adapter has no ${missing} for`
      )
    }
  }

  /** Adds or replaces a dynamic registration; never shadows a built-in agent. */
  setDynamic(registration: StructuredAgentRegistration): void {
    const { agent } = registration.definition
    if (this.builtInAgents.has(agent)) {
      throw new Error(`structured agent ${agent} is built in and cannot be replaced dynamically`)
    }
    this.assertValidRegistration(registration)
    this.byAgent.set(agent, registration)
  }

  deleteDynamic(agent: string): boolean {
    if (this.builtInAgents.has(agent)) {
      return false
    }
    return this.byAgent.delete(agent)
  }

  registration(agent: string): StructuredAgentRegistration | null {
    return this.byAgent.get(agent) ?? null
  }

  registrations(): readonly StructuredAgentRegistration[] {
    return [...this.byAgent.values()]
  }

  definition(agent: string): StructuredAgentDefinition | null {
    return this.byAgent.get(agent)?.definition ?? null
  }

  definitions(): readonly StructuredAgentDefinition[] {
    return this.registrations().map((registration) => registration.definition)
  }

  /** Live sessions may narrow declared capabilities, never widen them. */
  capabilities(agent: string): AgentSessionCapabilities | null {
    return this.definition(agent)?.capabilities ?? null
  }
}
