import { assertTerminalStartAllowed } from './terminal-start-ownership'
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
    if (opts.checkResume && opts.command && !workspace.connectionId) {
      await assertTerminalStartAllowed(
        this,
        opts.command,
        opts.checkResume === 'saved' ? opts : undefined
      )
    }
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
