import { switchAccountForNewLaunch } from '../../agent-session/installation/account-switch-for-launch'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { TerminalCreateOptions } from './terminal-create-options'
import {
  resolveAgentTerminalCreateOptions,
  prepareHostAgentTerminalLaunch
} from './runtime-agent-terminal-startup'
import { RuntimeTerminalNames } from '../title/runtime-terminal-names'
import {
  firstSizeFor,
  type FirstSize,
  type FirstSizePane
} from '../../../ipc/pty/delivery/pty-first-size'

export abstract class RuntimeAgentLaunchPreparation extends RuntimeTerminalNames {
  async resolveAgentTerminalCreateOptions(
    workspace: TerminalWorkspaceLaunchScope,
    opts: TerminalCreateOptions,
    sessionOptions: Readonly<Record<string, SessionOptionValue>> | undefined = opts.sessionOptions
  ): Promise<TerminalCreateOptions> {
    const resolvedLaunch = await resolveAgentTerminalCreateOptions(
      workspace,
      opts,
      {
        store: this.store,
        hostIdentity: this.runtimeId,
        toSessionOptions: (preferences) => this.toAgentSessionOptions(preferences)
      },
      sessionOptions
    )
    const agent = opts.startupAgent
    if (
      (agent === 'claude' || agent === 'codex') &&
      !workspace.connectionId &&
      resolvedLaunch.launchRuntime?.platform === process.platform &&
      !resolvedLaunch.launchRuntime.pty.terminalWindowsWslDistro &&
      !opts.accountEnv &&
      !opts.resumeProviderSession &&
      !opts.resumeOrigin &&
      !opts.reopensPane &&
      !opts.resumesSleepingRecord &&
      !opts.historySeed &&
      !opts.agentArgs &&
      !opts.extraAgentArgs &&
      opts.isNewSession !== false
    ) {
      const model = resolvedLaunch.appliedSessionOptions?.model ?? sessionOptions?.model
      await switchAccountForNewLaunch(
        this,
        this.store?.getSettings(),
        agent,
        typeof model === 'string' ? model : undefined
      )
    }
    return prepareHostAgentTerminalLaunch(workspace, opts, resolvedLaunch, this.accounts)
  }

  /** The first grid of a terminal this process starts in `pane`, from what its windows last measured. */
  protected firstPaneSize(pane: FirstSizePane): FirstSize {
    return firstSizeFor(this.getWorkspaceSessionForWorktree(pane.workspaceId), pane, {
      byGroupId: this.windowPublishers.grids.byGroupId ?? this.terminalGroupGridSizes,
      singleGroup:
        this.windowPublishers.grids.singleGroupFor(
          this.windowPublishers.views.windowIdFor(pane.workspaceId),
          this.authoritativeWindowId
        ) ?? this.singleGroupWorkspaceGridSize
    })
  }
}
