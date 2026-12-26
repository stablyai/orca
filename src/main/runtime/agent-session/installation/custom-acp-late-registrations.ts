// Custom ACP agents come from settings, which can change while the host runs.

import type { StructuredAgentLateRegistrations } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { listCustomAcpAgents } from '../../../acp/custom/custom-acp-agent-registry'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter
} from './structured-agent-runtime-registration-types'
import {
  customAcpRuntimeRegistration,
  STRUCTURED_AGENT_RUNTIME_REGISTRATIONS
} from './structured-agent-runtime-registrations'

/** Built-in adapters plus the settings-defined custom ACP ones the host creates on demand. */
export function createStructuredAgentRuntimeAdapters(context: StructuredAgentAdapterContext) {
  const registrations = STRUCTURED_AGENT_RUNTIME_REGISTRATIONS.map(
    ({ definition, createAdapter }) => ({ definition, adapter: createAdapter(context) })
  )
  const custom = customAcpLateRegistrations(context)
  return {
    registrations,
    late: custom.late,
    closing: custom.closing,
    all: (): StructuredAgentRuntimeAdapter[] => [
      ...registrations.map((registration) => registration.adapter),
      ...custom.adapters
    ]
  }
}

function customAcpLateRegistrations(context: StructuredAgentAdapterContext): {
  late: StructuredAgentLateRegistrations
  /** Every adapter built so far, a removed agent's included, so closing the host closes its chats. */
  adapters: readonly StructuredAgentRuntimeAdapter[]
  /** Called before shutdown snapshots the adapters, so none is created that it would not close. */
  closing: () => void
} {
  const adapters: StructuredAgentRuntimeAdapter[] = []
  let closing = false
  return {
    adapters,
    closing: () => {
      closing = true
    },
    late: {
      definition: (agent) => customAcpRuntimeRegistration(agent)?.definition ?? null,
      createAdapter: (agent) => {
        const registration = closing ? null : customAcpRuntimeRegistration(agent)
        if (!registration) {
          throw new Error(
            closing
              ? `structured agent ${agent} cannot start while the host closes`
              : `structured agent ${agent} is not defined on this host`
          )
        }
        const created = registration.createAdapter(context)
        adapters.push(created)
        return created
      },
      agents: () => listCustomAcpAgents().map(({ id }) => id)
    }
  }
}
