import { agentLaunchQuotingShell } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import {
  CODEX_PROFILE_HOME_BINDING_ENV,
  codexCommandArgs,
  codexProfilesInArgs
} from '../../../../shared/agent-launch/startup/codex-profile'
import {
  isPosixSetupAgentSequenceLaunchCommand,
  resolveSetupAgentSequenceLaunchCommand,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV
} from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import type { RuntimePtyController } from '../../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import { getCompatibleSelectedCodexHomePath } from '../host-env/codex-home'
import { codexProfileLaunchEnv } from '../host-env/codex-profile-launch-check'
import { syncManagedCodexProfiles } from '../../../codex/configuration/homes/codex-managed-home-profiles'
import { readCodexRestartOwner } from '../host-env/codex-restart-runtime'
import { resolvePtySpawnStartupTarget } from '../host-env/spawn-startup-target'
import type { PtyRuntimeControllerDeps } from './controller-deps'

export async function verifyCodexRestartProfile(
  deps: Pick<
    PtyRuntimeControllerDeps,
    | 'store'
    | 'getSettings'
    | 'getSelectedCodexHomePath'
    | 'prepareCodexResumeHome'
    | 'reconcileSharedRuntimeResumeHome'
    | 'resolvePtySpawnStartupCwd'
  >,
  args: Parameters<NonNullable<RuntimePtyController['verifyCodexRestartProfile']>>[0]
): Promise<void> {
  const { workspace, pty, tabId, launch, session } = args
  const { command, env, envToDelete, launchRuntime } = launch
  const { providerSession, useSelectedAccount } = session
  const shell = agentLaunchQuotingShell(
    launchRuntime ?? {
      platform: process.platform,
      pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
    }
  )
  const sequenced = resolveSetupAgentSequenceLaunchCommand(env ?? {}, command)
  if (
    env?.[CODEX_PROFILE_HOME_BINDING_ENV] === undefined &&
    !(
      isPosixSetupAgentSequenceLaunchCommand(command) &&
      !env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]?.trim()
    ) &&
    ![command, sequenced].some(
      (line) =>
        line &&
        codexCommandArgs(line, shell).some((codex) => codexProfilesInArgs(codex.args).length)
    )
  ) {
    return
  }
  const startup = await resolvePtySpawnStartupTarget({
    worktreeId: pty.worktreeId,
    cwd: workspace.path,
    sessionId: undefined,
    connectionId: workspace.connectionId,
    shellOverride: undefined,
    plannedPty: launchRuntime?.pty,
    projectRuntimeSource: {
      kind: 'store',
      store: deps.store,
      workspace,
      connectionId: workspace.connectionId,
      tabId
    },
    preAdopted: false,
    getSettings: deps.getSettings,
    resolveStartupCwd: (id, cwd, fallback) =>
      deps.resolvePtySpawnStartupCwd(id, cwd, fallback, workspace.connectionId),
    wslStartHold: { wslBackgroundStart: true, isNewSession: true }
  })
  const target = startup.codexSelectionTarget
  const verify = async (home: string | null, pinned = false) => {
    const selectedHome = getCompatibleSelectedCodexHomePath(target, home)
    if (selectedHome && !workspace.connectionId && target.runtime !== 'wsl') {
      await syncManagedCodexProfiles(selectedHome)
    }
    await codexProfileLaunchEnv(
      {
        launchAgent: 'codex',
        envToDelete,
        preAdopted: false,
        agentRunsOnThisHost: !workspace.connectionId,
        codexSelectionTarget: target,
        shellOverride: startup.terminalRuntimeOptions.shellOverride,
        cwd: startup.cwd,
        deps
      },
      command,
      selectedHome,
      env,
      pinned
    )
  }
  const selectedHome = async () =>
    (await deps.getSelectedCodexHomePath?.(target, env, { launchesCodex: true })) ?? null
  if (target.runtime === 'wsl') {
    return verify(await selectedHome())
  }
  if (workspace.connectionId) {
    return verify(null)
  }
  const windowsOwner =
    process.platform === 'win32' &&
    useSelectedAccount &&
    providerSession &&
    deps.getSettings?.()?.codexShareHistoryAcrossAccounts !== false
      ? await readCodexRestartOwner(pty.ptyId)
      : null
  const preview = await deps.prepareCodexResumeHome({
    launchAgent: 'codex',
    providerSession: providerSession ?? undefined,
    target,
    launchEnv: env,
    useSelectedAccount,
    restartProfileCheck: {
      verifyHome: (home) => verify(home, true),
      ...(windowsOwner &&
        !windowsOwner.wsl && {
          windowsFallback: { ptyId: pty.ptyId, homeRoute: windowsOwner.record?.homeRoute }
        })
    }
  })?.preparation
  if (preview?.outcome === 'resume') {
    return verify(await deps.reconcileSharedRuntimeResumeHome(preview, selectedHome), true)
  }
  return verify(await selectedHome())
}
