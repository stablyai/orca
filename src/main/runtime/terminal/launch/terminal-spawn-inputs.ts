import { firstSizeFor, type FirstSizePane, type FirstSize } from '../../../pty/pane/pty-first-size'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { AttachedWindowPublishers } from '../../session-graph/attached-window-publishers'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

const AGENT_HOOK_RUNTIME_ENV_KEYS = [
  'ORCA_AGENT_HOOK_PORT',
  'ORCA_AGENT_HOOK_TOKEN',
  'ORCA_AGENT_HOOK_ENV',
  'ORCA_AGENT_HOOK_VERSION',
  'ORCA_AGENT_HOOK_TRANSPORT',
  'ORCA_AGENT_HOOK_PROMPT_CONTEXT',
  'ORCA_AGENT_HOOK_ENDPOINT'
] as const

type TerminalSpawnInputsHost = {
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  getAuthoritativeWindowId(): number | null
  getGroupGridSizes(): Parameters<typeof firstSizeFor>[2]['byGroupId']
  getSingleGroupGridSize(): Parameters<typeof firstSizeFor>[2]['singleGroup']
  readAgentHookEnv(): Record<string, string> | undefined
  readHostAccountEnv(): Record<string, string>
}

/** What a terminal main starts is given: its first grid and its workspace's environment. */
export class TerminalSpawnInputs {
  constructor(
    private readonly host: TerminalSpawnInputsHost,
    private readonly windowPublishers: AttachedWindowPublishers
  ) {}

  /** The first grid of a terminal this process starts in `pane`, from what its windows last measured. */
  firstPaneSize(pane: FirstSizePane): FirstSize {
    return firstSizeFor(this.host.getWorkspaceSession(pane.workspaceId), pane, {
      byGroupId: this.windowPublishers.grids.byGroupId ?? this.host.getGroupGridSizes(),
      singleGroup:
        this.windowPublishers.grids.singleGroupFor(
          this.windowPublishers.views.windowIdFor(pane.workspaceId),
          this.host.getAuthoritativeWindowId()
        ) ?? this.host.getSingleGroupGridSize()
    })
  }

  workspaceEnv(
    scope: TerminalWorkspaceLaunchScope,
    baseEnv: Record<string, string>,
    agentTeamsEnv?: Record<string, string>
  ): Record<string, string> {
    const cleanBaseEnv = { ...baseEnv }
    for (const key of AGENT_HOOK_RUNTIME_ENV_KEYS) {
      delete cleanBaseEnv[key]
    }
    // Spawn stamps pane ids and jcode dir; match the window's ORCA_WORKSPACE_ID for every workspace kind.
    const env = {
      ...cleanBaseEnv,
      ...agentTeamsEnv,
      ...this.host.readAgentHookEnv(),
      ORCA_WORKSPACE_ID: scope.id
    }
    if (!scope.folderWorkspace) {
      return env
    }
    return {
      ...env,
      ORCA_PROJECT_GROUP_ID: scope.folderWorkspace.projectGroupId,
      ORCA_WORKSPACE_ROOT: scope.folderWorkspace.folderPath
    }
  }

  /** A split is a plain shell: it takes the host's account pointer, as every create does. */
  splitEnv(
    workspace: TerminalWorkspaceLaunchScope,
    env: Record<string, string> | undefined
  ): Record<string, string> {
    return this.workspaceEnv(workspace, {
      ...(workspace.connectionId ? {} : this.host.readHostAccountEnv()),
      ...env
    })
  }
}
