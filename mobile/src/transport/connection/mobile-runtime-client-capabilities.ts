import { AI_VAULT_CHAT_ROWS_CLIENT_CAPABILITY } from '../../../../src/shared/ai-vault/contracts/ai-vault-runtime-capabilities'
import {
  AGENT_SESSION_COMMANDS_ON_REQUEST_CAPABILITY,
  AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY,
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_HOLD_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
} from '../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY,
  AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY,
  AGENT_SESSION_TURN_ITEM_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../src/shared/agent-session/requests/agent-session-current-requests-capability'
import {
  AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY,
  SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY
} from '../../../../src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import {
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_TAB_CLOSED_CLIENT_CAPABILITY,
  AGENT_LAUNCH_UNSTARTED_TAB_CLIENT_CAPABILITY
} from '../../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import { AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY } from '../../../../src/shared/agent-session/options/protocol/agent-session-optional-model-capability'
import { remoteRuntimeClientCapabilities } from '../../../../src/shared/remote-runtime/remote-runtime-client-capabilities'
import { AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { COMPRESSED_FRAMES_CLIENT_CAPABILITY } from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-compressed-frame'
import { PACED_FRAMES_CLIENT_CAPABILITY } from '../../../../src/shared/remote-runtime/e2ee/paired-e2ee-paced-frame'
import { MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { TERMINAL_HOST_PANE_RESPAWN_CLIENT_CAPABILITY } from '../../../../src/shared/terminal/pty/lifecycle/host-pane-respawn-capability'
import { AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY } from '../../../../src/shared/agent-launch/installation/agent-cli-update'
import { RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY } from '../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'

export const MOBILE_RUNTIME_CLIENT_CAPABILITIES = remoteRuntimeClientCapabilities([
  AGENT_SESSION_COMMANDS_ON_REQUEST_CAPABILITY,
  AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
  AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_HOLD_RUNTIME_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  // Render every registered host agent so new agents remain usable without a phone release.
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  // Render Pi dialogs through existing approval/question cards.
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  // The model picker reads an options report with no model (OMP, or a chat at rest) as unknown.
  AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY,
  SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY,
  // Opts into the typed turn record; without it the host sends the legacy status carrier.
  AGENT_SESSION_TURN_ITEM_CAPABILITY,
  // Advertise both structured and terminal launch support so the host may choose either outcome.
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  // Reads a listed launch tab with no terminal yet as not started, so the host may show it early.
  AGENT_LAUNCH_UNSTARTED_TAB_CLIENT_CAPABILITY,
  // Reads `agent_launch_tab_closed` (a user closed its tab, which stopped it) as a definite answer.
  AGENT_LAUNCH_TAB_CLOSED_CLIENT_CAPABILITY,
  // Native chat offers no Stop for a turn the host restored but could not confirm.
  AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY,
  AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY,
  // The session view follows a tab's terminal handle, so a pane the host restarts shows its new terminal.
  TERMINAL_HOST_PANE_RESPAWN_CLIENT_CAPABILITY,
  // Makes this connection eligible for the desktop's relay host list and row watches, so Home Bots'
  // relay list stays live on relayHostsChanged.
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  // Every socket this list is sent on reads frames through MobileE2EEV2PhysicalChannel, which inflates them.
  COMPRESSED_FRAMES_CLIENT_CAPABILITY,
  // The same channel joins a relayed host's parts and answers each with a receipt.
  PACED_FRAMES_CLIENT_CAPABILITY,
  // Mobile History has no depth footer, so a host may list each chat once.
  AI_VAULT_CHAT_ROWS_CLIENT_CAPABILITY,
  // The logical client reads a reply over one frame in parts, e.g. a large desktop's worktree.ps.
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY,
  // Re-checks agent CLIs on agentCliUpdateFinished, so mid-update checks need not wait on the host.
  AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY
])

export const MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD =
  'runtime.clientCapabilities.update' as const

export function mobileRuntimeClientCapabilityUpdateParams(
  pageCapabilities: readonly string[] = []
): {
  clientCapabilities: string[]
} {
  return { clientCapabilities: [...MOBILE_RUNTIME_CLIENT_CAPABILITIES, ...pageCapabilities] }
}

export function mobileRuntimeClientCapabilityUpdateRequest(args: {
  id: string
  deviceToken: string
}): {
  id: string
  deviceToken: string
  method: typeof MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD
  params: { clientCapabilities: string[] }
} {
  return {
    id: args.id,
    deviceToken: args.deviceToken,
    method: MOBILE_RUNTIME_CLIENT_CAPABILITY_UPDATE_METHOD,
    params: mobileRuntimeClientCapabilityUpdateParams()
  }
}

export function advertiseMobileRuntimeClientCapabilities(
  send: (request: unknown) => boolean | void,
  id: string,
  deviceToken: string
): void {
  send(mobileRuntimeClientCapabilityUpdateRequest({ id, deviceToken }))
}
