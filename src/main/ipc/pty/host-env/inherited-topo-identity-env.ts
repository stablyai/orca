// Who a Topo child is: its terminal, pane, chat session, launch, hook channel, bot, agent team, host
// stamp and remote target. Each child gets these from the Topo that starts it. A host process (the
// desktop app, Electron serve, topod, the terminal daemon) is never such a child itself, so any copy it
// inherited names a terminal or agent of whichever Topo launched it, and a child holding it could pass
// as that owner terminal.
import {
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  TOPO_ACP_DIRECT_MCP_AGENT_ENV,
  TOPO_AGENT_SESSION_SPAWN_TOKEN_ENV,
  TOPO_AGENT_SESSION_TOOL_TOKEN_ENV,
  TOPO_SHARED_TOOL_PROCESS_PROVIDER_ENV,
  REMOTE_RUNTIME_SELECTOR_ENV_KEYS
} from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  ORCHESTRATION_COMPATIBILITY_ATTACHMENT_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV
} from '../../../../shared/orchestration/orchestration-compatibility-evidence'
import { AGENT_PANE_HOOK_ENV_KEYS, TOPO_AGENT_SESSION_CALLER_ENV_KEYS } from './spawn-env-keys'

export { REMOTE_RUNTIME_SELECTOR_ENV_KEYS }

/** Set on an agent-teams leader pane (claude-agent-teams-service.ts). */
export const AGENT_TEAMS_TEAM_ID_ENV = 'TOPO_AGENT_TEAMS_TEAM_ID'

export const INHERITED_TOPO_IDENTITY_ENV_KEYS = [
  'TOPO_TERMINAL_HANDLE',
  ...AGENT_PANE_HOOK_ENV_KEYS,
  ...TOPO_AGENT_SESSION_CALLER_ENV_KEYS,
  TOPO_AGENT_SESSION_SPAWN_TOKEN_ENV,
  TOPO_AGENT_SESSION_TOOL_TOKEN_ENV,
  TOPO_SHARED_TOOL_PROCESS_PROVIDER_ENV,
  TOPO_ACP_DIRECT_MCP_AGENT_ENV,
  // Shared Antigravity server exports these to child shells; strip so nested providers cannot inherit them.
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_APP_DATA_DIR',
  // A pane's workspace scope (terminal-workspace-scope.ts).
  'TOPO_WORKSPACE_ID',
  'TOPO_PROJECT_GROUP_ID',
  'TOPO_WORKSPACE_ROOT',
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  ...REMOTE_RUNTIME_SELECTOR_ENV_KEYS,
  AGENT_TEAMS_TEAM_ID_ENV,
  'TOPO_AGENT_TEAMS_TOKEN',
  'TOPO_AGENT_TEAMS_LEADER_PANE',
  'TOPO_AGENT_TEAMS_SHIM_DIR',
  // A WSL pane's host stamp (wsl-topo-env.ts).
  ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV,
  ORCHESTRATION_COMPATIBILITY_ATTACHMENT_ENV
] as const

/** Also a user's own override (claude-agent-teams-shim-env.ts), so dropped only beside a team's id. */
export const INHERITED_TOPO_TEAM_ENV_KEYS = ['TOPO_AGENT_TEAMS_SHIM_BIN'] as const

/** Run by each host process before it starts any child, so every spawn path starts from a clean env.
 *  Call it from the host entry body, never at import time: shared chunks also load into the CLI.
 *  The built Electron main runs the same drop from its banner (config/build-plugins). */
export function dropInheritedTopoIdentityEnv(env: NodeJS.ProcessEnv = process.env): void {
  if (env[AGENT_TEAMS_TEAM_ID_ENV]) {
    for (const key of INHERITED_TOPO_TEAM_ENV_KEYS) {
      delete env[key]
    }
  }
  for (const key of INHERITED_TOPO_IDENTITY_ENV_KEYS) {
    delete env[key]
  }
}
