import { mergeGitConfigEnvProtocol } from '../../../shared/git/commands/git-credential-prompt-env'
import { createWindowsAppPathSnapshot } from '../../pty/environment/windows-app-path'
import { restoreManagedDataAccountEnvironment } from '../../../shared/agent-launch/environment/managed-data-account-environment'
import { ORCA_IMAGE_PROTOCOL_ENV } from '../../../shared/terminal/images/terminal-image-protocol'
import { removeAppImageRuntimeEnv } from '../../pty/shell-startup/appimage-terminal-env'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import { removeChromiumCrashpadPipeName } from '../../pty/shell-startup/chromium-crashpad-pipe-env'
import { applyWindowsRegistryEnvironment } from '../../pty/environment/windows-environment-registry'
import { removeInheritedVsCodeGitAskpass } from '../../pty/shell-startup/vscode-git-askpass-env'
import { stripInheritedBuildModeEnv } from '../../pty/shell-startup/build-mode-env'
import { stripPiProcessOwnerEnv } from '../../pty/shell-startup/pi-process-owner-env'
import { removeInheritedNoColor } from '../../pty/shell-startup/terminal-color-env'
import { stampInheritedTmuxEnv } from '../../pty/shell-startup/inherited-tmux-env'
import { isWindowsGitBashShellPath } from '../../pty/shell-startup/git-bash'
import { applyScrubSafeAgentEnvAliases } from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { removeUnspecifiedPaneIdentityEnv } from './local-pty-launch-context'
import type { LocalPtyLaunchPlan } from './local-pty-launch-plan'
import type { LocalPtyProviderOptions } from './local-pty-provider-types'
import type { PtySpawnOptions } from '../pty/provider-contract'
import {
  removeOrcaVirtualDisplayEnv,
  stripInheritedAgentSessionEnv
} from '#shared/agent-launch/startup/parent-agent-session-env'

/** Pane ownership must be fresh even when Orca itself was launched inside an agent. */
export function buildLocalPtySpawnEnvironment(args: {
  id: string
  spawn: PtySpawnOptions
  getOptions: () => LocalPtyProviderOptions
  plan: LocalPtyLaunchPlan
  vsCodeGitAskpassDead?: boolean
}): Record<string, string> | Promise<Record<string, string>> {
  const { id, spawn, getOptions, plan, vsCodeGitAskpassDead } = args
  const spawnEnv = buildInheritedLocalPtyEnvironment(
    spawn.env,
    spawn.envToDelete,
    vsCodeGitAskpassDead
  )

  // Windows LANG cannot set Python console encoding; PYTHONUTF8 prevents garbled CJK stdio.
  if (process.platform === 'win32') {
    spawnEnv.PYTHONUTF8 ??= '1'
    if (isWindowsGitBashShellPath(plan.shellPath)) {
      // Git login files otherwise cd to HOME instead of the requested terminal cwd.
      spawnEnv.CHERE_INVOKING ??= '1'
    }
  }

  if (!getOptions().buildSpawnEnv) {
    return spawnEnv
  }
  return getOptions().buildSpawnEnv!(id, spawnEnv, {
    explicitEnv: spawn.env ?? {},
    command: spawn.command,
    launchAgent: spawn.launchAgent,
    codexHomePathOverride: spawn.codexHomePathOverride,
    antigravityAccountPrepared: spawn.antigravityAccountPrepared === true,
    cwd: plan.cwd,
    shellPath: plan.shellPath,
    isWsl: plan.isWslShell,
    wslDistro: plan.launchWslDistro,
    // Main's background starts get the same no-boot prep as a passive restore (STA-12870).
    wslPassiveRestore: spawn.wslPassiveRestore === true || spawn.wslBackgroundStart === true
  })
}

function deleteEnvironmentKeys(
  env: Record<string, string>,
  keys: readonly string[] | undefined
): void {
  if (!keys || keys.length === 0) {
    return
  }
  if (process.platform !== 'win32') {
    for (const key of keys) {
      delete env[key]
    }
    return
  }
  const deletedUppers = new Set(keys.map((key) => key.toUpperCase()))
  for (const key of Object.keys(env)) {
    if (deletedUppers.has(key.toUpperCase())) {
      delete env[key]
    }
  }
}

export function buildInheritedLocalPtyEnvironment(
  explicitEnv: Record<string, string> | undefined,
  envToDelete: readonly string[] = [],
  vsCodeGitAskpassDead = false
): Record<string, string> {
  const inheritedEnv = stripInheritedBuildModeEnv(process.env)
  restoreManagedDataAccountEnvironment(inheritedEnv)
  applyWindowsRegistryEnvironment(inheritedEnv, { explicitEnv })
  removeChromiumCrashpadPipeName(inheritedEnv)
  if (vsCodeGitAskpassDead) {
    removeInheritedVsCodeGitAskpass(inheritedEnv)
  }
  const spawnEnv: Record<string, string> = {
    ...mergeGitConfigEnvProtocol(inheritedEnv, explicitEnv),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: 'Orca',
    // TUIs gate features on version; plain-node/test launches lack the app version.
    TERM_PROGRAM_VERSION: process.env.ORCA_APP_VERSION ?? '0.0.0-dev',
    // supports-hyperlinks rejects Orca by name despite xterm supporting OSC 8; force support.
    FORCE_HYPERLINK: '1'
  } satisfies Record<string, string>
  if (explicitEnv?.[ORCA_IMAGE_PROTOCOL_ENV] === undefined) {
    delete spawnEnv[ORCA_IMAGE_PROTOCOL_ENV]
  }
  removeUnspecifiedPaneIdentityEnv(spawnEnv, explicitEnv)
  stampInheritedTmuxEnv(spawnEnv, explicitEnv)
  stripPiProcessOwnerEnv(spawnEnv)
  removeAppImageRuntimeEnv(spawnEnv)
  removeChromiumDisabledSessionBus(spawnEnv)
  removeOrcaVirtualDisplayEnv(spawnEnv, explicitEnv)
  removeInheritedNoColor(spawnEnv)
  stripInheritedAgentSessionEnv(spawnEnv, { launchEnv: explicitEnv, envToDelete })
  deleteEnvironmentKeys(spawnEnv, envToDelete)
  if (explicitEnv?.TERM) {
    spawnEnv.TERM = explicitEnv.TERM
  }
  // Create aliases after stripping/deletion so none outlives its source value.
  applyScrubSafeAgentEnvAliases(spawnEnv)

  spawnEnv.LANG ??= 'en_US.UTF-8'
  return process.platform === 'win32'
    ? createWindowsAppPathSnapshot(
        spawnEnv,
        [...Object.keys(explicitEnv ?? {}), ...envToDelete].some(
          (key) => key.toLowerCase() === 'path'
        )
          ? {}
          : process.env
      )
    : spawnEnv
}

/** App-level env builders can reintroduce deleted keys; enforce isolation after they finish. */
export function enforceLocalPtySpawnEnvironmentOverrides(
  spawn: PtySpawnOptions,
  finalEnv: Record<string, string>
): void {
  stripPiProcessOwnerEnv(finalEnv)
  stripInheritedAgentSessionEnv(finalEnv, {
    launchEnv: spawn.env,
    envToDelete: spawn.envToDelete
  })
  deleteEnvironmentKeys(finalEnv, spawn.envToDelete)
  if (spawn.env?.TERM) {
    finalEnv.TERM = spawn.env.TERM
  }
}
