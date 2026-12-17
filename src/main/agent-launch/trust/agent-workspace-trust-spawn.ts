import { TUI_AGENT_CONFIG, isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { resolveTerminalWorkspacePath } from '../../../shared/shell/launch/terminal-startup-cwd'
import {
  applyAgentWorkspaceTrust,
  type AgentTrustLaunchContext,
  type AgentTrustSpawnFields
} from './agent-workspace-trust'
import {
  AGENT_TRUST_KEYED_BY_START_FOLDER,
  shouldPreTrustSessionWorkspace
} from './execution-host-workspace-trust'
import type { Repo } from '../../../shared/repository/repo-types'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../shared/worktree/id'
import {
  shouldPreTrustAgentWorkspace,
  resolveAgentWorkspaceTrustOwner,
  type AgentWorkspaceTrustDecision
} from '../../../shared/agent-launch/permissions/agent-workspace-trust-decision'

type AgentWorkspaceTrustSetting =
  | Partial<Pick<GlobalSettings, 'agentWorkspaceTrustEnabled'>>
  | null
  | undefined

export type AgentWorkspaceTrustRepoLookup = {
  getRepo?: (repoId: string) => Pick<Repo, 'agentWorkspaceTrust'> | undefined
}

/** Folder workspaces and floating terminals have no repo, so only the global setting applies. */
export function agentWorkspaceTrustDecisionForWorkspace(
  workspaceId: string | undefined,
  store: AgentWorkspaceTrustRepoLookup | undefined
): AgentWorkspaceTrustDecision | undefined {
  const scope = workspaceId ? parseWorkspaceKey(workspaceId) : null
  if (!workspaceId || scope?.type === 'folder') {
    return undefined
  }
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  const repoId = splitWorktreeId(worktreeId)?.repoId
  return repoId ? store?.getRepo?.(repoId)?.agentWorkspaceTrust : undefined
}

/** A host's folder-trust choices, read when a chat starts. */
export type StructuredChatWorkspaceTrust = {
  workspaceTrustSettings: () => AgentWorkspaceTrustSetting
  /** The launching repo's pre-trust decision; undefined outside a repo or before one is made. */
  workspaceTrustRepoDecision: (
    location: AgentSessionExecutionLocation | null
  ) => AgentWorkspaceTrustDecision | undefined
}

/** A chat's repo decision; a folder workspace has none, so the global setting decides. */
export function structuredChatWorkspaceTrustDecision(
  location: Pick<AgentSessionExecutionLocation, 'workspaceId' | 'workspaceKind'> | null | undefined,
  store: AgentWorkspaceTrustRepoLookup | undefined
): AgentWorkspaceTrustDecision | undefined {
  return location?.workspaceKind === 'folder'
    ? undefined
    : agentWorkspaceTrustDecisionForWorkspace(location?.workspaceId, store)
}

/** Return null for no-op spawns: an extra async tick can reorder pane reservations. */
export function applyAgentWorkspaceTrustToSpawn(
  args: {
    launchAgent: unknown
    /** Placement workspace id; its root may differ from the agent’s starting folder. */
    worktreeId: string | undefined
    /** Section root to pre-trust for this launch; never part of the terminal identity. */
    trustWorktreeId?: string
    /** The resolved folder the agent starts in; floating terminals have only this. */
    cwd: string | undefined
    store:
      | ({
          getFolderWorkspace: (id: string) => { folderPath: string } | undefined
        } & AgentWorkspaceTrustRepoLookup)
      | undefined
    isFreshLaunch: boolean
    settings: AgentWorkspaceTrustSetting
    spawnOptions: AgentTrustSpawnFields
  } & AgentTrustLaunchContext
): Promise<void> | null {
  const trustWorkspaceId = resolveAgentWorkspaceTrustOwner(args)
  if (
    !args.isFreshLaunch ||
    !shouldPreTrustAgentWorkspace(
      args.settings?.agentWorkspaceTrustEnabled,
      agentWorkspaceTrustDecisionForWorkspace(trustWorkspaceId, args.store)
    )
  ) {
    return null
  }
  const preset = isTuiAgent(args.launchAgent)
    ? TUI_AGENT_CONFIG[args.launchAgent].preflightTrust
    : undefined
  if (!preset) {
    return null
  }
  const workspaceRoot = resolveTerminalWorkspacePath(
    trustWorkspaceId,
    (folderWorkspaceId) => args.store?.getFolderWorkspace(folderWorkspaceId)?.folderPath
  )
  const workspacePath = AGENT_TRUST_KEYED_BY_START_FOLDER[preset]
    ? args.cwd || workspaceRoot
    : workspaceRoot
  if (!workspacePath) {
    return null
  }
  return applyAgentWorkspaceTrust(preset, workspacePath, {
    env: args.env,
    claudeAuth: args.claudeAuth,
    wslDistro: args.wslDistro,
    connectionId: args.connectionId,
    codexHome: args.codexHome
  }).then((fields) => {
    if (fields.agentWorkspaceTrust) {
      args.spawnOptions.agentWorkspaceTrust = fields.agentWorkspaceTrust
    }
  })
}

/** Chats start their agent without a trust prompt: read-only Codex chats need folder trust to load
 *  .codex config, and Claude Chat drops a folder's .claude/settings.json allow rules without it. */
export async function applyStructuredChatWorkspaceTrust(
  preset: 'claude' | 'codex',
  args: {
    workspacePath: string
    launchEnv: Record<string, string | undefined>
    envIsComplete?: boolean
    wslDistro: string | null
    codexHome?: string
    settings: AgentWorkspaceTrustSetting
    repoDecision: AgentWorkspaceTrustDecision | undefined
  }
): Promise<void> {
  if (!shouldPreTrustAgentWorkspace(args.settings?.agentWorkspaceTrustEnabled, args.repoDecision)) {
    return
  }
  await applyAgentWorkspaceTrust(preset, args.workspacePath, {
    env: args.launchEnv,
    ...(args.envIsComplete ? { envIsComplete: true } : {}),
    claudeAuth: null,
    wslDistro: args.wslDistro,
    connectionId: null,
    ...(args.codexHome ? { codexHome: args.codexHome } : {})
  })
}

type ChatPreTrustStore = AgentWorkspaceTrustRepoLookup & {
  getSettings: () => AgentWorkspaceTrustSetting
  getFolderWorkspace?: (folderWorkspaceId: string) => { folderPath: string } | undefined
}

/** Orca's chat pre-trust policy for one launch, read from the store when the chat starts. */
export function chatWorkspacePreTrust(
  store: () => ChatPreTrustStore
): (location: AgentSessionExecutionLocation) => Promise<boolean> {
  return (location) =>
    shouldPreTrustSessionWorkspace({
      location,
      globalEnabled: store().getSettings()?.agentWorkspaceTrustEnabled,
      repoDecision:
        location.workspaceKind === 'folder'
          ? undefined
          : agentWorkspaceTrustDecisionForWorkspace(location.workspaceId, store()),
      resolveFolderPath: (folderId) => store().getFolderWorkspace?.(folderId)?.folderPath
    })
}
