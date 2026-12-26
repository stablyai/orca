import type { RuntimeGroupFolderCreateInput } from './runtime-group-folder-setup'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '#shared/worktree/types'
import { resolveStartupAgentLaunchRuntime } from '../../terminal/launch/agent-launch-scope-runtime'
import { projectGroupHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type { UnattendedSetupTrustContext } from '../../../workspace-hooks/effective-hook-config'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import type { CreatedWorktreeTerminals } from '../startup/created-worktree-terminals'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

export type GroupFolderCreationHost = {
  requireStore(): RuntimeStore
  toResolvedWorktree(workspace: FolderWorkspace): ResolvedWorktree
  resolveLaunchScope(
    selector: string,
    createdWorktree: Worktree | undefined,
    options: { wslUserAct?: boolean },
    resolvedWorktree: ResolvedWorktree,
    resolvedFolder: FolderWorkspace
  ): Promise<TerminalWorkspaceLaunchScope>
  readSetupTrust(): UnattendedSetupTrustContext | undefined
  waitForSetup(handle: string, signal?: AbortSignal): Promise<{ exitCode: number | null }>
}

/** Finishes creating a project group's folder workspace: its setup, then its first agent. */
export class GroupFolderCreation {
  constructor(
    private readonly host: GroupFolderCreationHost,
    private readonly terminals: CreatedWorktreeTerminals
  ) {}

  async finish(
    input: RuntimeGroupFolderCreateInput,
    group: ProjectGroup,
    workspace: FolderWorkspace
  ) {
    const store = this.host.requireStore()
    const { prepareGroupFolderCreation, groupFolderCreationIsUserAct } =
      await import('./runtime-group-folder-setup')
    const worktree = this.host.toResolvedWorktree(workspace)
    const activation: { wslUserAct?: true } = groupFolderCreationIsUserAct(input)
      ? { wslUserAct: true }
      : {}
    const scope = await this.host.resolveLaunchScope(
      `id:${worktree.id}`,
      undefined,
      activation,
      worktree,
      workspace
    )
    const owner = projectGroupHookOwner(group)
    return prepareGroupFolderCreation({
      input,
      group,
      workspace,
      settings: store.getSettings(),
      trust: this.host.readSetupTrust(),
      ports: this.terminals.portsFor(
        {
          ...activation,
          terminalImageViewerSupported: input.terminalImageViewerSupported,
          signal: input.signal
        },
        () => {},
        worktree
      ),
      wait: (handle, signal) => this.host.waitForSetup(handle, signal),
      startupEnvironment: {
        launchScope: scope,
        repo: owner ?? {
          path: workspace.folderPath,
          connectionId: workspace.connectionId,
          executionHostId: workspace.executionHostId
        },
        settings: store.getSettings(),
        getLaunchRuntime: (agent) => resolveStartupAgentLaunchRuntime(store, scope, agent)
      }
    })
  }
}
