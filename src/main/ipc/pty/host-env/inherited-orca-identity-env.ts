// Who an Orca child is: its terminal, pane, chat session, launch, hook channel, bot, agent team, host
// stamp and remote target. Each child gets these from the Orca that starts it. A host process (the
// desktop app, Electron serve, orcad, the terminal daemon) is never such a child itself, so any copy it
// inherited names a terminal or agent of whichever Orca launched it, and a child holding it could pass
// as that owner terminal.
import {
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  ORCA_ACP_DIRECT_MCP_AGENT_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV,
  REMOTE_RUNTIME_SELECTOR_ENV_KEYS
} from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  ORCHESTRATION_COMPATIBILITY_ATTACHMENT_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV
} from '../../../../shared/orchestration/orchestration-compatibility-evidence'
import { AGENT_PANE_HOOK_ENV_KEYS, ORCA_AGENT_SESSION_CALLER_ENV_KEYS } from './spawn-env-keys'
import { assertLiveHostProcessBootstrap, type HostProcessBootstrap } from './host-process-bootstrap'

export { REMOTE_RUNTIME_SELECTOR_ENV_KEYS }

/** Set on an agent-teams leader pane (claude-agent-teams-service.ts). */
export const AGENT_TEAMS_TEAM_ID_ENV = 'ORCA_AGENT_TEAMS_TEAM_ID'

export const INHERITED_ORCA_IDENTITY_ENV_KEYS: readonly string[] = [
  'ORCA_TERMINAL_HANDLE',
  ...AGENT_PANE_HOOK_ENV_KEYS,
  ...ORCA_AGENT_SESSION_CALLER_ENV_KEYS,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV,
  ORCA_ACP_DIRECT_MCP_AGENT_ENV,
  // Shared Antigravity server exports these to child shells; strip so nested providers cannot inherit them.
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_APP_DATA_DIR',
  // A pane's workspace scope (terminal-workspace-scope.ts).
  'ORCA_WORKSPACE_ID',
  'ORCA_PROJECT_GROUP_ID',
  'ORCA_WORKSPACE_ROOT',
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  ...REMOTE_RUNTIME_SELECTOR_ENV_KEYS,
  AGENT_TEAMS_TEAM_ID_ENV,
  'ORCA_AGENT_TEAMS_TOKEN',
  'ORCA_AGENT_TEAMS_LEADER_PANE',
  'ORCA_AGENT_TEAMS_SHIM_DIR',
  // A WSL pane's host stamp (wsl-orca-env.ts).
  ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV,
  ORCHESTRATION_COMPATIBILITY_ATTACHMENT_ENV
]

/** Also a user's own override (claude-agent-teams-shim-env.ts), so dropped only beside a team's id. */
export const INHERITED_ORCA_TEAM_ENV_KEYS: readonly string[] = ['ORCA_AGENT_TEAMS_SHIM_BIN']

function inheritedIdentityKeys(
  env: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform
): readonly string[] {
  if (platform !== 'win32') {
    return env[AGENT_TEAMS_TEAM_ID_ENV]
      ? [...INHERITED_ORCA_IDENTITY_ENV_KEYS, ...INHERITED_ORCA_TEAM_ENV_KEYS]
      : INHERITED_ORCA_IDENTITY_ENV_KEYS
  }

  // A spread of Windows process.env loses case-insensitive lookup.
  const keys = Object.keys(env)
  const inTeam = keys.some((key) => key.toUpperCase() === AGENT_TEAMS_TEAM_ID_ENV && env[key])
  return keys.filter((key) => {
    const name = key.toUpperCase()
    return (
      INHERITED_ORCA_IDENTITY_ENV_KEYS.includes(name) ||
      (inTeam && INHERITED_ORCA_TEAM_ENV_KEYS.includes(name))
    )
  })
}

export function stripInheritedOrcaIdentityEnv(
  env: Readonly<Record<string, string>>,
  platform?: NodeJS.Platform
): Record<string, string>
export function stripInheritedOrcaIdentityEnv(
  env: Readonly<NodeJS.ProcessEnv>,
  platform?: NodeJS.Platform
): NodeJS.ProcessEnv
export function stripInheritedOrcaIdentityEnv(
  env: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const childEnv = { ...env }
  for (const key of inheritedIdentityKeys(childEnv, platform)) {
    delete childEnv[key]
  }
  return childEnv
}

export function dropInheritedOrcaIdentityEnv(host: HostProcessBootstrap): void {
  assertLiveHostProcessBootstrap(host)
  for (const key of inheritedIdentityKeys(host.env, process.platform)) {
    delete host.env[key]
  }
}
