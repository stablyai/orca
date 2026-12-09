import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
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
  protected abstract assertBotTerminalBudgetAllowed(workspaceId: string): Promise<void>

  protected abstract beginBotTerminalBudgetWork(
    workspaceId: string,
    sourceId: string,
    inherited?: readonly string[]
  ): Promise<() => Promise<void>>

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
    if (
      resolvedLaunch.command ||
      resolvedLaunch.startupAgent ||
      resolvedLaunch.launchAgent ||
      resolvedLaunch.launchConfig
    ) {
      await this.assertBotTerminalBudgetAllowed(workspace.id)
    }
    return prepareHostAgentTerminalLaunch(workspace, opts, resolvedLaunch, this.accounts)
  }

  protected async withBotTerminalBudget(
    workspaceId: string,
    opts: TerminalCreateOptions,
    sourceId: string,
    spawn: (
      guarded: TerminalCreateOptions
    ) => ReturnType<NonNullable<RuntimePtyController['spawn']>>
  ): ReturnType<NonNullable<RuntimePtyController['spawn']>> {
    const needsCoverage =
      opts.command ||
      opts.startupAgent ||
      opts.launchAgent ||
      opts.launchConfig ||
      opts.botBudgetOwnerIds?.length
    const cleanup = needsCoverage
      ? await this.beginBotTerminalBudgetWork(workspaceId, sourceId, opts.botBudgetOwnerIds)
      : async () => {}
    let started = false
    try {
      const result = await spawn({
        ...opts,
        onBeforeProviderSpawn: () => {
          opts.onBeforeProviderSpawn?.()
          opts.onPtySpawnDispatched?.({
            launchConfig: opts.launchConfig,
            launchAgent: opts.launchAgent
          })
          started = true
        }
      })
      if (!started && result.isReattach) {
        await cleanup()
      }
      return result
    } catch (error) {
      if (!started) {
        await cleanup()
      }
      throw error
    }
  }

  /** The first grid of a terminal this process starts in `pane`, from what its windows last measured. */
  protected firstPaneSize(pane: FirstSizePane): FirstSize {
    return firstSizeFor(this.getWorkspaceSessionForWorktree(pane.workspaceId), pane, {
      byGroupId: this.terminalGroupGridSizes,
      singleGroup: this.singleGroupWorkspaceGridSize
    })
  }
}
