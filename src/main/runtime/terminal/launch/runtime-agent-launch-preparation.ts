import { resolveTerminalStartupCwd } from '../../../../shared/shell/launch/terminal-startup-cwd'
import { parseResumeInvocations } from '../../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveStartupCwdWithFallback } from '../../../ipc/pty/host-env/spawn-startup-target'
import { getLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import {
  recoverFreshSpawnProviderRouting,
  routesFreshSpawnsToLocalProvider
} from '../../../ipc/pty/host-env/fresh-spawn-routing'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-path-blocked-distro'
import {
  getWslContextFromWorktreeId,
  resolveWslSessionContext
} from '../../../daemon/pty-subprocess/wsl-session-context'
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
    return prepareHostAgentTerminalLaunch(workspace, opts, resolvedLaunch, this.accounts)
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
      const startupCwd = resolveTerminalStartupCwd(workspace.path, cwd) ?? workspace.path
      if (resolveWslSessionContext({ cwd: startupCwd, ...pty })) {
        return
      }
      if (isWslUncPath(workspace.path)) {
        // The daemon's fresh session ID carries the worktree even for a drive-letter cwd.
        const provider = getLocalPtyProvider()
        await recoverFreshSpawnProviderRouting(provider, undefined)
        if (
          !(provider instanceof LocalPtyProvider) &&
          !routesFreshSpawnsToLocalProvider(provider) &&
          getWslContextFromWorktreeId(workspace.id)
        ) {
          return
        }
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
          if (resolveWslSessionContext({ cwd: startup.cwd, ...pty })) {
            return
          }
        }
      }
    }
    const saved = requested?.checkResume === 'saved' ? requested : undefined
    if (requested?.command && requested.command !== launch.command) {
      await assertTerminalStartAllowed(this, requested.command, saved)
    }
    if (launch.command) {
      await assertTerminalStartAllowed(this, launch.command, saved)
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
