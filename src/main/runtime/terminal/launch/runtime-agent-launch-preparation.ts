import { switchAccountForNewLaunch } from '../../agent-session/installation/account-switch-for-launch'
import { resolveTerminalStartupCwd } from '../../../../shared/shell/launch/terminal-startup-cwd'
import { parseResumeInvocations } from '../../../ai-vault/structured-sessions/resume-invocations'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { resolveStartupCwdWithFallback } from '../../../pty/host-env/spawn-startup-target'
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
import { resolveLocalLaunchRuntime } from './agent-launch-scope-runtime'
import type { RuntimeAccountController } from '../../agent-session/environment/runtime-account-controller'
import type { AutomaticSwitch } from '../../agent-session/usage-limits/automatic-switch'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { toAgentSessionOptions } from '../../session-construction/agent-session/agent-session-launch-options'
import { reconcileManagedAgentHooksForLaunch } from '../../../agent-hooks/installation/managed-agent-hook-launch-reconcile'

export type RuntimeAgentLaunchPreparationHost = {
  getStore(): RuntimeStore | null
  getRuntimeId(): string
  getAccounts(): RuntimeAccountController
  ensureStructuredAgentSessionHost(): Promise<void>
  getAutomaticSwitchRuntime(): AutomaticSwitch
}

/** Plans a terminal's agent launch, and refuses a fresh start whose session another owner holds. */
export class RuntimeAgentLaunchPreparation {
  constructor(private readonly host: RuntimeAgentLaunchPreparationHost) {}

  async resolveCreateOptions(
    workspace: TerminalWorkspaceLaunchScope,
    opts: TerminalCreateOptions,
    sessionOptions: Readonly<Record<string, SessionOptionValue>> | undefined = opts.sessionOptions
  ): Promise<TerminalCreateOptions> {
    const resolvedLaunch = await resolveAgentTerminalCreateOptions(
      workspace,
      opts,
      {
        store: this.host.getStore(),
        hostIdentity: this.host.getRuntimeId(),
        toSessionOptions: toAgentSessionOptions
      },
      sessionOptions
    )
    const store = this.host.getStore()
    // The planner also turns a bare `claude` or `codex` command into a managed launch.
    const agent = opts.startupAgent ?? (opts.launchAgent ? undefined : resolvedLaunch.launchAgent)
    if (
      (agent === 'claude' || agent === 'codex') &&
      !workspace.connectionId &&
      resolvedLaunch.launchRuntime?.platform === process.platform &&
      store &&
      // A WSL shell can start before its default distro is known.
      (process.platform !== 'win32' ||
        (!isWslShellName(resolvedLaunch.launchRuntime.pty.shellOverride) &&
          !resolveLocalLaunchRuntime(resolvedLaunch, workspace, store).wsl)) &&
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
        () => this.host.getAutomaticSwitchRuntime(),
        store.getSettings(),
        agent,
        typeof model === 'string' ? model : undefined
      )
    }
    if (store && resolvedLaunch.launchAgent && !workspace.connectionId) {
      await reconcileManagedAgentHooksForLaunch(
        () => store.getSettings(),
        resolvedLaunch.launchAgent,
        () => Boolean(resolveLocalLaunchRuntime(resolvedLaunch, workspace, store).wsl)
      )
    }
    return prepareHostAgentTerminalLaunch(workspace, opts, resolvedLaunch, this.host.getAccounts())
  }

  /** Stable pane adoption never executes the command. Only a fresh native spawn checks ownership. */
  async checkFreshStart(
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
          this.host.getStore() ?? undefined,
          this.host.getStore()?.getSettings(),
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
      await assertTerminalStartAllowed(this.host, requested.command, saved, scope)
    }
    if (launch.command) {
      await assertTerminalStartAllowed(this.host, launch.command, saved, scope)
    }
  }
}
