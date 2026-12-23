// Runs a user-defined local command as an ACP agent, with no agent-specific behavior.

import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { AcpLaunchGate } from '../launch/acp-launch-gate'
import type { AcpAccountBinding } from '../launch/acp-account-binding'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { directoryAccountBinding } from '../launch/acp-account-binding'
import type { StructuredAgentSessionHistory } from '../../native-chat/conversation-adoption/structured-agent-cli-conversations'
import type { CustomAcpAgent } from '../../../shared/agent-launch/custom-acp/custom-acp-agent'

// Orca knows nothing about where a custom agent keeps its sign-in, so chats pin only the user's
// home under a variable of Orca's own; the agent reads its usual store.
const CUSTOM_ACP_ACCOUNT: AcpAccountBinding = directoryAccountBinding(
  'ORCA_CUSTOM_ACP_HOME',
  (homePath) => homePath
)

// Session History reads no custom agent's store.
const CUSTOM_ACP_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: () => null
}

const launchGates = new Map<string, AcpLaunchGate>()

/** One per custom agent id, so removing its install fences that agent's chat starts and checks.
 *  Its starts don't queue: Orca serializes cold starts only for sign-ins it manages. */
export function customAcpLaunchGate(id: string, label: string): AcpLaunchGate {
  let gate = launchGates.get(id)
  if (!gate) {
    gate = new AcpLaunchGate(label, undefined, false)
    launchGates.set(id, gate)
  }
  return gate
}

export function customAcpLaunchSpec(agent: CustomAcpAgent): AcpLaunchSpec {
  const args = [...agent.args]
  return {
    agent: agent.id,
    launchGate: customAcpLaunchGate(agent.id, agent.name),
    command: agent.command,
    // The command is the agent's whole identity; no terminal Command setting names it.
    ignoreAgentCommandSetting: true,
    args: () => [...args],
    env: { ...agent.env },
    dialect: GENERIC_ACP_DIALECT,
    loginCommand: [],
    account: CUSTOM_ACP_ACCOUNT,
    installDirectories: () => [],
    // A session in a private folder, only when someone asks for the list. Orca can't know how an
    // arbitrary agent removes sessions, so one without ACP delete may keep it in its history.
    modelDiscovery: {
      kind: 'session',
      listingNamesConfiguredModel: false,
      inPrivateFolder: true,
      listsOnDemand: true,
      keepsListingSession: true
    },
    transcriptImport: null,
    sessionHistory: CUSTOM_ACP_SESSION_HISTORY
  }
}
