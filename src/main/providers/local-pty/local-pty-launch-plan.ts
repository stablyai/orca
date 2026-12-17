import { win32 as pathWin32 } from 'node:path'
import { recognizeAgentProcessFromCommandLine } from '../../../shared/agent-status/process/agent-process-recognition'
import { isWindowsGitBashShell } from '../../../shared/shell/launch/windows-terminal-shell'
import {
  isPotentialWindowsGitBashShell,
  resolveWindowsGitBashShellPathAsync
} from '../../pty/shell-startup/git-bash'
import { resolveUnixPaneShellPath } from '../../daemon/shell-readiness/shell-ready'
import { getDefaultWslDistro } from '../../wsl/discovery/distro-catalog'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import {
  getDefaultCwd,
  getWslContextFromPreferredDistro,
  getWslContextFromWorktreeId
} from './local-pty-launch-context'
import type { LocalPtyProviderOptions } from './local-pty-provider-types'
import type { getShellLaunchConfig } from './local-pty-shell-ready'
import { ensureNodePtySpawnHelperExecutable } from './local-pty-executable-spawn'
import {
  resolveEffectiveWindowsPowerShell,
  shouldProbeWindowsPowerShellAvailability,
  type WindowsPowerShellShellFamily
} from '../shell-launch/windows/powershell'
import { buildWindowsPowerShellSpawnAttempts } from '../shell-launch/windows/shell-fallback-chain'
import { resolveWindowsShellLaunchArgs } from '../shell-launch/windows/shell-args'
import type { WindowsPowerShellStartupCommandStaging } from '../shell-launch/windows/shell-args'
import { assertSafeAgentStartupCwd } from '../working-directory/default-cwd'
import type { PtySpawnOptions } from '../pty/provider-contract'

type WslLaunchContext = { distro: string; treatPosixCwdAsWsl: true }
type LocalPtyLaunchSeed = {
  args: PtySpawnOptions
  startupAgentRecognition: ReturnType<typeof recognizeAgentProcessFromCommandLine>
  defaultCwd: string
  cwd: string
  wslInfo: ReturnType<typeof parseWslPath>
  worktreeWslContext: WslLaunchContext | undefined
  preferredWslContext: WslLaunchContext | undefined
  launchWslContext: WslLaunchContext | undefined
}

export type LocalPtyLaunchPlan = {
  startupAgentRecognition: ReturnType<typeof recognizeAgentProcessFromCommandLine>
  defaultCwd: string
  cwd: string
  wslInfo: ReturnType<typeof parseWslPath>
  worktreeWslContext: WslLaunchContext | undefined
  preferredWslContext: WslLaunchContext | undefined
  launchWslContext: WslLaunchContext | undefined
  shellPath: string
  shellArgs: string[]
  effectiveCwd: string
  validationCwd: string
  startupCommandDeliveredInShellArgs: boolean
  startupCommandStaging?: WindowsPowerShellStartupCommandStaging
  windowsFallbackAttempts: ReturnType<typeof buildWindowsPowerShellSpawnAttempts>
  shellReadyLaunch: ReturnType<typeof getShellLaunchConfig> | null
  getFallbackShellReadyConfig:
    | ((shell: string) => ReturnType<typeof getShellLaunchConfig>)
    | undefined
  // Fallback must undo primary launch env without regenerating wrapper keys.
  primaryPreLaunchEnv: Record<string, string | undefined>
  isWslShell: boolean
  launchWslDistro: string | null
}

export class DeferredLocalPtyLaunchPlan {
  constructor(
    readonly pending: string | null | Promise<string | null>,
    readonly finish: (resolved: string | null) => LocalPtyLaunchPlan
  ) {}
}

function finalizeLocalPtyLaunchPlan(
  seed: LocalPtyLaunchSeed,
  shell: {
    shellPath: string
    shellArgs: string[]
    effectiveCwd: string
    validationCwd: string
    startupCommandDeliveredInShellArgs?: boolean
    startupCommandStaging?: WindowsPowerShellStartupCommandStaging
    windowsFallbackAttempts?: ReturnType<typeof buildWindowsPowerShellSpawnAttempts>
  }
): LocalPtyLaunchPlan {
  ensureNodePtySpawnHelperExecutable()
  const isWslShell =
    Boolean(seed.wslInfo) || pathWin32.basename(shell.shellPath).toLowerCase() === 'wsl.exe'
  return {
    startupAgentRecognition: seed.startupAgentRecognition,
    defaultCwd: seed.defaultCwd,
    cwd: seed.cwd,
    wslInfo: seed.wslInfo,
    worktreeWslContext: seed.worktreeWslContext,
    preferredWslContext: seed.preferredWslContext,
    launchWslContext: seed.launchWslContext,
    shellPath: shell.shellPath,
    shellArgs: shell.shellArgs,
    effectiveCwd: shell.effectiveCwd,
    validationCwd: shell.validationCwd,
    startupCommandDeliveredInShellArgs: shell.startupCommandDeliveredInShellArgs ?? false,
    ...(shell.startupCommandStaging ? { startupCommandStaging: shell.startupCommandStaging } : {}),
    windowsFallbackAttempts: shell.windowsFallbackAttempts ?? [],
    shellReadyLaunch: null,
    getFallbackShellReadyConfig: undefined,
    primaryPreLaunchEnv: {},
    isWslShell,
    launchWslDistro: isWslShell ? (seed.launchWslContext?.distro ?? null) : null
  }
}

function createWindowsLocalPtyLaunchPlan(
  seed: LocalPtyLaunchSeed,
  getOptions: () => LocalPtyProviderOptions
): LocalPtyLaunchPlan | DeferredLocalPtyLaunchPlan {
  const { args, cwd, defaultCwd, worktreeWslContext } = seed
  // A per-tab override wins over the default shell setting.
  const requestedShellFamily =
    args.shellOverride ||
    getOptions().getWindowsShell?.() ||
    process.env.COMSPEC ||
    'powershell.exe'
  const shellFamily = worktreeWslContext ? 'wsl.exe' : requestedShellFamily
  if (!seed.launchWslContext && pathWin32.basename(shellFamily).toLowerCase() === 'wsl.exe') {
    seed.launchWslContext = getWslContextFromPreferredDistro(getDefaultWslDistro())
  }
  const normalizedShellFamily = pathWin32.basename(shellFamily).toLowerCase()
  const shouldProbeGitBash = isPotentialWindowsGitBashShell(shellFamily)
  // Normalize family names and paths so PowerShell resolution can fall back to inbox powershell.exe.
  const powerShellImplementation = getOptions().getWindowsPowerShellImplementation?.()
  const resolvedShellFamily: WindowsPowerShellShellFamily =
    normalizedShellFamily === 'powershell.exe' || normalizedShellFamily === 'pwsh.exe'
      ? normalizedShellFamily
      : normalizedShellFamily === 'cmd.exe' || normalizedShellFamily === 'wsl.exe'
        ? normalizedShellFamily
        : undefined
  const shouldProbePwsh = shouldProbeWindowsPowerShellAvailability({
    shellFamily: resolvedShellFamily,
    implementation: powerShellImplementation
  })
  const shouldResolvePowerShellFamily =
    powerShellImplementation !== undefined || pathWin32.basename(shellFamily) === shellFamily
  const finish = (pwsh: string | null, resolvedGitBashPath: string | null): LocalPtyLaunchPlan => {
    let shellPath: string
    if (resolvedGitBashPath) {
      shellPath = resolvedGitBashPath
    } else if (isWindowsGitBashShell(shellFamily)) {
      shellPath = 'powershell.exe'
    } else {
      const effective = shouldResolvePowerShellFamily
        ? resolveEffectiveWindowsPowerShell({
            shellFamily: resolvedShellFamily,
            implementation: powerShellImplementation,
            pwshAvailable: pwsh !== null
          })
        : null
      // The found path is kept by the spawn chain, so Auto searches once.
      shellPath = (effective === 'pwsh.exe' ? pwsh : null) ?? effective ?? shellFamily
    }
    // Bare pwsh.exe may resolve to a failing Store alias; use absolute executable/fallback attempts.
    const windowsFallbackAttempts = buildWindowsPowerShellSpawnAttempts({
      shellPath,
      cwd,
      defaultCwd,
      wslContext: seed.launchWslContext,
      startupCommand: args.command
    })
    const primaryAttempt = windowsFallbackAttempts[0]
    if (primaryAttempt) {
      return finalizeLocalPtyLaunchPlan(seed, {
        shellPath: primaryAttempt.shellPath,
        shellArgs: primaryAttempt.shellArgs,
        effectiveCwd: primaryAttempt.effectiveCwd,
        validationCwd: primaryAttempt.validationCwd,
        startupCommandDeliveredInShellArgs: primaryAttempt.startupCommandDeliveredInShellArgs,
        ...(primaryAttempt.startupCommandStaging
          ? { startupCommandStaging: primaryAttempt.startupCommandStaging }
          : {}),
        windowsFallbackAttempts
      })
    }
    const resolved = resolveWindowsShellLaunchArgs(
      shellPath,
      cwd,
      defaultCwd,
      seed.launchWslContext,
      args.command
    )
    return finalizeLocalPtyLaunchPlan(seed, {
      shellPath,
      shellArgs: resolved.shellArgs,
      effectiveCwd: resolved.effectiveCwd,
      validationCwd: resolved.validationCwd,
      startupCommandDeliveredInShellArgs: resolved.startupCommandDeliveredInShellArgs === true,
      ...(resolved.startupCommandStaging
        ? { startupCommandStaging: resolved.startupCommandStaging }
        : {}),
      windowsFallbackAttempts
    })
  }
  if (shouldProbeGitBash) {
    return new DeferredLocalPtyLaunchPlan(
      resolveWindowsGitBashShellPathAsync(shellFamily),
      (resolvedGitBashPath) => finish(null, resolvedGitBashPath)
    )
  }
  return shouldProbePwsh
    ? new DeferredLocalPtyLaunchPlan(getOptions().findPwsh?.() ?? null, (pwsh) =>
        finish(pwsh, null)
      )
    : finish(null, null)
}

export function createLocalPtyLaunchPlan(
  args: PtySpawnOptions,
  getOptions: () => LocalPtyProviderOptions
): LocalPtyLaunchPlan | DeferredLocalPtyLaunchPlan {
  const startupAgentRecognition = args.command
    ? recognizeAgentProcessFromCommandLine(args.command)
    : null

  const defaultCwd = getDefaultCwd()
  const cwd = args.cwd || defaultCwd
  // Validate effective cwd: omitted cwd resolves to a safe default; explicit Windows drive roots are allowed.
  if (args.command && startupAgentRecognition) {
    assertSafeAgentStartupCwd(cwd, args.command, {
      allowExplicitWindowsDriveRoot: Boolean(args.cwd?.trim())
    })
  }
  const wslInfo = process.platform === 'win32' ? parseWslPath(cwd) : null
  const worktreeWslContext =
    process.platform === 'win32' ? getWslContextFromWorktreeId(args.worktreeId) : undefined
  const preferredWslContext =
    process.platform === 'win32'
      ? getWslContextFromPreferredDistro(args.terminalWindowsWslDistro)
      : undefined
  const seed: LocalPtyLaunchSeed = {
    args,
    startupAgentRecognition,
    defaultCwd,
    cwd,
    wslInfo,
    worktreeWslContext,
    preferredWslContext,
    launchWslContext:
      wslInfo !== null
        ? getWslContextFromPreferredDistro(wslInfo.distro)
        : (worktreeWslContext ?? preferredWslContext)
  }
  if (wslInfo) {
    const shellPath = 'wsl.exe'
    const resolved = resolveWindowsShellLaunchArgs(shellPath, cwd, defaultCwd)
    return finalizeLocalPtyLaunchPlan(seed, {
      shellPath,
      shellArgs: resolved.shellArgs,
      effectiveCwd: resolved.effectiveCwd,
      validationCwd: resolved.validationCwd
    })
  }
  if (process.platform === 'win32') {
    return createWindowsLocalPtyLaunchPlan(seed, getOptions)
  }
  const shellPath = resolveUnixPaneShellPath(
    args.env ?? {},
    args.shellOverride,
    getOptions().getDefaultShell?.()
  )
  return finalizeLocalPtyLaunchPlan(seed, {
    shellPath,
    // shellOverride already includes settings resolution; only spawn-supplied args identify the profile launch.
    shellArgs:
      !args.command && !args.launchAgent && args.terminalShellArgs !== undefined
        ? args.terminalShellArgs
        : ['-l'],
    effectiveCwd: cwd,
    validationCwd: cwd
  })
}
