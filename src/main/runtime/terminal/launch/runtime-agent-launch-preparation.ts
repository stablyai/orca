import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import { resolveTerminalStartupCwd } from '../../../../shared/shell/launch/terminal-startup-cwd'
import { parseResumeInvocations } from '../../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveStartupCwdWithFallback } from '../../../ipc/pty/host-env/spawn-startup-target'
import { getWslContextFromWorktreeId } from '../../../providers/local-pty/local-pty-launch-context'
import { isWslShellName } from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { resolvePlainTerminalPtyOptions } from '../../../workspaces/execution-host/local-project-runtime-resolution'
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

  /** Stable pane adoption never executes the command. Only a fresh native spawn checks ownership. */
  async checkFreshTerminalStart(
    workspace: TerminalWorkspaceLaunchScope,
    cwd: string,
    tabId: string | undefined,
    launch: TerminalCreateOptions,
    requested?: TerminalCreateOptions
  ): Promise<void> {
    if (requested && !requested.checkResume) {
      return
    }
    if (workspace.connectionId || (!launch.command && !requested?.command)) {
      return
    }
    let startupCwd = resolveTerminalStartupCwd(workspace.path, cwd) ?? workspace.path
    let unknownStartupCwd = false
    let wslRuledOut = process.platform !== 'win32'
    if (process.platform === 'win32') {
      if (
        ![requested?.command, launch.command].some(
          (command) => command && parseResumeInvocations(command).length
        )
      ) {
        return
      }
      const pty =
        launch.launchRuntime?.pty ??
        resolvePlainTerminalPtyOptions(
          this.store ?? undefined,
          this.store?.getSettings(),
          workspace.id,
          launch.shellOverride,
          workspace,
          tabId
        )
      // wsl.exe can select its default distro before Orca has discovered the name.
      if (
        getWslContextFromWorktreeId(workspace.id) ||
        isWslShellName(pty.shellOverride) ||
        isWslUncPath(startupCwd)
      ) {
        return
      }
      if (isWslUncPath(workspace.path)) {
        // A POSIX cwd can require a probe inside the distro. Never boot it for an ownership check.
        if (!cwd.startsWith('/') || !(await blockedWslDistroForPath(workspace.path))) {
          const startup = await resolveStartupCwdWithFallback(
            {
              worktreeId: workspace.id,
              cwd,
              resolveStartupCwd: (_, path, fallback) =>
                resolveTerminalStartupCwd(workspace.path, path, fallback)
            },
            pty
          )
          if (
            (startup.cwd && (isWslUncPath(startup.cwd) || startup.cwd.startsWith('/'))) ||
            (startup.prevalidatedCwd && isWslUncPath(startup.prevalidatedCwd))
          ) {
            return
          }
          if (startup.cwd) {
            startupCwd = startup.cwd
            wslRuledOut = true
          } else {
            unknownStartupCwd = true
          }
        } else {
          unknownStartupCwd = true
        }
      } else {
        wslRuledOut = true
      }
    }
    const scope = {
      cwd: unknownStartupCwd ? null : startupCwd,
      ...(!unknownStartupCwd && !isWslUncPath(workspace.path)
        ? { missingCwdFallback: workspace.path }
        : {}),
      ...(wslRuledOut ? { wslDistro: null } : {})
    }
    const saved = requested?.checkResume === 'saved' ? requested : undefined
    if (requested?.command && requested.command !== launch.command) {
      await assertTerminalStartAllowed(this, requested.command, saved, scope)
    }
    if (launch.command) {
      await assertTerminalStartAllowed(this, launch.command, saved, scope)
    }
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
