import { DESKTOP_RPC_CALLER } from '../rpc/callers/rpc-caller-identity'
import { OWNER_RPC_CALLER_SCOPE } from '../rpc/callers/rpc-caller-scope'
import {
  BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY,
  ITEM_WAIT_ENDED_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import {
  AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY
} from '#shared/automations/automation-runtime-capabilities'
import { GOOGLE_TRIGGERS_RUNTIME_CAPABILITY } from '#shared/google/google-connect-types'
import { GIT_REVERT_CONFLICT_CLIENT_CAPABILITY } from '#shared/git/commands/git-commit-action'
import { GIT_GRAPH_TAB_CAPABILITY } from '#shared/source-control/runtime/git-graph-capabilities'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import {
  REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY
} from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES } from '#shared/agent-session/capabilities/structured-agent-session-renderer-client-capabilities'
import {
  AGENT_LAUNCH_PROMPT_UNCONFIRMED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_TAB_CLOSED_CLIENT_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  TERMINAL_QUICK_COMMAND_LARGE_LISTS_RUNTIME_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY
} from '#shared/terminal/quick-commands/terminal-quick-command-capabilities'

/** Curate one capability set for unary/streaming desktop calls; remote-only gates can alter local semantics even on the same build. */
export const DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES: readonly RuntimeCapability[] = [
  GIT_GRAPH_TAB_CAPABILITY,
  GIT_REVERT_CONFLICT_CLIENT_CAPABILITY,
  ...STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
  REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY,
  // Agent-launch authorization requires this even for the same-build desktop renderer.
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  // Read unconfirmed prompt replays after interrupted delivery.
  AGENT_LAUNCH_PROMPT_UNCONFIRMED_RUNTIME_CAPABILITY,
  // Treat closed launch tabs as silent cancellation instead of unknown failure.
  AGENT_LAUNCH_TAB_CLOSED_CLIENT_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LARGE_LISTS_RUNTIME_CAPABILITY,
  // Without it the host shows Waiting items to this window as In progress.
  BOTS_ITEM_WAITING_CAPABILITY,
  // Without it the host leaves out items' wait_ended events.
  ITEM_WAIT_ENDED_CAPABILITY,
  // Without it the host sends Discord/Telegram/Lark/iMessage chat origins as `side`.
  BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY,
  // Without it the host leaves Feishu/Lark and Telegram message rules out of automations.
  AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY,
  // Without it the host leaves Gmail and Calendar rules out of automations.
  GOOGLE_TRIGGERS_RUNTIME_CAPABILITY
] as const

const desktop = { caller: DESKTOP_RPC_CALLER }
const scopedDesktop = { ...desktop, callerScope: OWNER_RPC_CALLER_SCOPE }

export function desktopRuntimeCaller(method?: string) {
  return method === 'status.get' ||
    method === 'agentCliUpdate.autoReceipts' ||
    method === 'agentCliUpdate.consentGet' ||
    method === 'agentCliUpdate.consentSet' ||
    method === 'project.checkSecretsReadiness' ||
    method === 'project.getInfisicalAuth' ||
    method === 'project.verifyInfisicalAuth' ||
    method === 'project.setInfisicalAuth' ||
    method === 'project.syncInfisicalConnector'
    ? scopedDesktop
    : desktop
}

export function desktopRuntimeDispatchOptions(
  connectionId: string,
  signal: AbortSignal,
  method?: string
) {
  return {
    signal,
    clientId: 'desktop-renderer',
    ...desktopRuntimeCaller(method),
    clientKind: 'runtime' as const,
    connectionId,
    clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES
  }
}

export function desktopRuntimeSubscriptionOptions(
  connectionId: string,
  signal: AbortSignal,
  method: string
) {
  return desktopRuntimeDispatchOptions(
    connectionId,
    signal,
    method === 'project.verifyInfisicalAuth' ? method : undefined
  )
}
