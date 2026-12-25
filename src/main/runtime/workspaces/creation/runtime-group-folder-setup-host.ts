import { OrcaRuntimeWithActivateManagedWorktree } from '../startup/workspace-activation'
import { prefetchRuntimeWorktreeCreateBase } from './runtime-worktree-create-base-prefetch'
import { toAgentSessionOptions } from '../../session-construction/agent-session/agent-session-launch-options'
import type { RuntimeGroupFolderCreateInput } from './runtime-group-folder-setup'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  navigationTargetsHost,
  type RuntimeNavigationTarget
} from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { RuntimeLocalWorktreeTerminalPorts } from '../startup/runtime-local-worktree-terminal-startup'
import { wslUserAct } from '../startup/workspace-create-activation'
import { resolveStartupAgentLaunchRuntime } from '../../terminal/launch/agent-launch-scope-runtime'
import { projectGroupHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { readUnattendedSetupTrustContext } from '../../../workspace-hooks/effective-hook-config'
import type { TerminalCreateOptions } from '../../terminal/launch/terminal-create-options'

export abstract class OrcaRuntimeWithGroupFolderSetup extends OrcaRuntimeWithActivateManagedWorktree {
  protected finishGroupFolderCreation = async (
    input: RuntimeGroupFolderCreateInput,
    group: ProjectGroup,
    workspace: FolderWorkspace
  ) => {
    const store = this.requireStore()
    const [
      { prepareGroupFolderCreation, groupFolderCreationIsUserAct },
      { buildWorktreeStartupForAgent, buildWorktreeStartupForDraft }
    ] = await Promise.all([
      import('./runtime-group-folder-setup'),
      import('../startup/runtime-worktree-agent-startup')
    ])
    const worktree = this.folderWorkspaceToResolvedWorktree(workspace)
    const activation: { wslUserAct?: true } = groupFolderCreationIsUserAct(input)
      ? { wslUserAct: true }
      : {}
    const scope = await this.resolveTerminalWorkspaceLaunchScope(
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
      trust: readUnattendedSetupTrustContext(this),
      ports: this.localWorktreeTerminalPorts(
        { ...activation, terminalImageViewerSupported: input.terminalImageViewerSupported },
        () => {},
        worktree
      ),
      wait: (handle, signal) => this.waitForSetupTerminalCompletion(handle, signal),
      startupBuilders: {
        agent: (agent, prompt, launchPreferences, inputs) =>
          buildWorktreeStartupForAgent({
            repo: owner ?? {
              path: workspace.folderPath,
              connectionId: workspace.connectionId,
              executionHostId: workspace.executionHostId
            },
            agent,
            prompt,
            launchPreferences,
            ...inputs,
            settings: store.getSettings(),
            getLaunchRuntime: (requested) =>
              resolveStartupAgentLaunchRuntime(store, scope, requested),
            toSessionOptions: toAgentSessionOptions
          }),
        draft: (draft, requestedAgent, launchSource, inputs) =>
          buildWorktreeStartupForDraft({
            repo: owner ?? {
              path: workspace.folderPath,
              connectionId: workspace.connectionId,
              executionHostId: workspace.executionHostId
            },
            draft,
            requestedAgent,
            originalAgent: inputs?.createdWithAgent ?? requestedAgent,
            agentArgs: inputs?.startupAgentArgs,
            sessionOptions:
              inputs?.startupSessionOptions ??
              toAgentSessionOptions(inputs?.startupLaunchPreferences),
            launchSource,
            settings: store.getSettings(),
            getLaunchRuntime: (agent) => resolveStartupAgentLaunchRuntime(store, scope, agent)
          })
      }
    })
  }

  protected shouldProvisionWorktreeInBackground(navigation?: RuntimeNavigationTarget): boolean {
    return (
      navigationTargetsHost(navigation ?? 'host') &&
      (!this.notifier || this.graphStatus !== 'ready' || !this.hasAuthoritativeWindow())
    )
  }

  protected localWorktreeTerminalPorts(
    args: Pick<TerminalCreateOptions, 'terminalImageViewerSupported' | 'wslUserAct' | 'signal'> & {
      navigation?: RuntimeNavigationTarget
    },
    activate: RuntimeLocalWorktreeTerminalPorts['activate'],
    worktree?: Worktree
  ): RuntimeLocalWorktreeTerminalPorts {
    const { signal } = args
    const launchContext = {
      ...wslUserAct(args),
      ...(args.terminalImageViewerSupported !== undefined
        ? { terminalImageViewerSupported: args.terminalImageViewerSupported }
        : {})
    }
    return {
      canSpawn: Boolean(this.ptyController?.spawn),
      provisionInBackground: () => this.shouldProvisionWorktreeInBackground(args.navigation),
      createTerminal: (selector, options) =>
        worktree
          ? this.createTerminal(selector, { ...options, ...launchContext, signal }, worktree)
          : this.createTerminal(selector, { ...options, ...launchContext, signal }),
      pasteDraft: (handle, draft) => this.pasteStartupDraftWhenReady(handle, draft),
      sendFollowup: (handle, followup, terminal) => {
        void this.deliverStartupFollowup(handle, followup, { terminalCreation: terminal, signal })
      },
      provision: (options) =>
        this.provisionManagedWorktreeTerminals({ ...options, ...launchContext, signal }, worktree),
      activate
    }
  }

  prefetchManagedWorktreeCreateBase(args: {
    repoSelector: string
    baseBranch?: string
  }): Promise<void> {
    return prefetchRuntimeWorktreeCreateBase({
      ...args,
      store: this.store,
      resolveRepo: (selector) => this.resolveRepoSelector(selector),
      remoteFetches: this.remoteFetches
    })
  }
}
