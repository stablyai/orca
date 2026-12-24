import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { assertWslDistroAllowed } from '@orca/process-host/wsl-distro-allowlist'
import {
  isBareWindowsExecutable,
  resolveWindowsPathExecutable,
  resolveWindowsPathExecutableAsync
} from '@orca/process-host/windows-path-executable'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { getDefaultWslDistro, listWslDistrosAsync } from '../../../wsl/discovery/distro-catalog'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import type { WslUncPathInfo as WslPathInfo } from '../../../../shared/file-access/wsl-paths'
import {
  buildWslCapturedLoginShellCommand,
  buildWslExecArgs,
  buildWslLoginShellCommand,
  type WslCapturedLoginShellCommand
} from '../../../../shared/shell/wsl/wsl-login-shell-command'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { UNTRANSLATED_GIT_OUTPUT_ENV } from '../../../../shared/git/commands/git-output-locale'
import { withWindowsLongPathGitArgs } from '../../../../shared/git/compatibility/windows-long-path-git-args'
import type { WslGitReadEnvironment } from './wsl-git-read-environment'
import {
  createWslProcessGroupTermination,
  type WslProcessGroupTermination
} from '../process-capture/wsl-process-group-termination'
import { translateUncArgForWsl } from './wsl-path-translation'
import { wslGuestShellPaths } from '../../../wsl/filesystem/wsl-guest-drive-path'
import { resolveWslInteropSpawnCwd } from '../../../wsl/execution/wsl-interop-spawn-directory'
import { noteWslDistroLaunched } from '../../../wsl/discovery/wsl-background-distro-gate'
import { OFFLINE_GIT_ENV, PATHSPEC_MODE_RESET_GIT_ENV } from '../git-environment/git-process-env'
import { wslGitObjectStorePrefix, wslGuestGraftFile } from './wsl-command-env-prefix'

const WSL_GIT_ZERO_RESET_ENV_KEYS = [
  'GIT_OPTIONAL_LOCKS',
  ...Object.keys(PATHSPEC_MODE_RESET_GIT_ENV)
]
const WSL_GIT_ZERO_RESET_ENV_KEY_SET: ReadonlySet<string> = new Set(WSL_GIT_ZERO_RESET_ENV_KEYS)

const WSL_CHECKPOINT_ENV_KEYS = [
  ...WSL_GIT_ZERO_RESET_ENV_KEYS,
  'GIT_INDEX_FILE',
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL'
] as const

/** Git settings direct WSL reads pass on the command line, so they need no login shell to reach the distro. */
export const WSL_DIRECT_GIT_FORWARDED_ENV: readonly string[] = [
  ...WSL_CHECKPOINT_ENV_KEYS,
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_GRAFT_FILE',
  ...Object.keys(OFFLINE_GIT_ENV)
]

const OFFLINE_GIT_ENV_VALUES: Readonly<Record<string, string>> = OFFLINE_GIT_ENV

function wslGitForwardedEnvValue(key: string, env: NodeJS.ProcessEnv | undefined): string | null {
  // A host graft path is invalid inside WSL; only an empty graft file maps to the guest.
  const value = key === 'GIT_GRAFT_FILE' ? wslGuestGraftFile(env?.[key]) : env?.[key]
  if (value === undefined) {
    return null
  }
  if (
    // Pin real ancestry even if the Windows parent already disables replacement objects.
    (key === 'GIT_NO_REPLACE_OBJECTS' && value === '1') ||
    key === 'GIT_GRAFT_FILE' ||
    value !== process.env[key] ||
    // Forward explicit `'0'` resets even when the host matches so WSL guest profiles cannot override them.
    (value === '0' && WSL_GIT_ZERO_RESET_ENV_KEY_SET.has(key)) ||
    (Object.hasOwn(OFFLINE_GIT_ENV_VALUES, key) && value === OFFLINE_GIT_ENV_VALUES[key])
  ) {
    return value
  }
  return null
}

// Forward caller-supplied Git overrides and explicit `'0'` resets into WSL without leaking non-zero host defaults.
// The offline pins go in the command too, so a login profile cannot re-enable lazy fetches.
function wslGitCheckpointEnvPrefix(env: NodeJS.ProcessEnv | undefined): string {
  if (!env) {
    return ''
  }
  let prefix = ''
  for (const key of WSL_DIRECT_GIT_FORWARDED_ENV) {
    const value = wslGitForwardedEnvValue(key, env)
    if (value !== null) {
      prefix += `${key}=${quotePosixShell(value)} `
    }
  }
  return prefix
}

// Carry Git locale pins in the WSL command; these assignment values are shell-safe.
const GIT_OUTPUT_LOCALE_SHELL_PREFIX = Object.entries(UNTRANSLATED_GIT_OUTPUT_ENV)
  .map(([key, value]) => `${key}=${value}`)
  .join(' ')
const GIT_OUTPUT_LOCALE_ENV_ARGS = Object.entries(UNTRANSLATED_GIT_OUTPUT_ENV).map(
  ([key, value]) => `${key}=${value}`
)

const GH_NON_INTERACTIVE_SHELL_PREFIX =
  "GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 GH_NO_EXTENSION_UPDATE_NOTIFIER=1 GH_SPINNER_DISABLED=1 GH_PAGER='' NO_COLOR=1 CLICOLOR_FORCE=0 GH_FORCE_TTY='' GH_DEBUG='' "

export type ResolvedCommand = {
  binary: string
  /** Original logical command name before Windows PATH resolution. */
  command?: string
  args: string[]
  cwd: string | undefined
  wsl: WslPathInfo | null
  wslMode: 'direct-git' | 'login-shell' | 'non-login-shell' | null
  /** Present only for a fenced (buffered) login-shell read. */
  captured?: WslCapturedLoginShellCommand
  termination?: WslProcessGroupTermination
}

let defaultWslDistroOverride: string | null = null

export function setDefaultWslDistroOverride(distro: string | null): void {
  defaultWslDistroOverride = distro
}

/** The distro a cwd-less gh/glab call falls back to when the host CLI is missing. */
export function defaultWslCliDistro(): string | null {
  return defaultWslDistroOverride ?? getDefaultWslDistro()
}

/** `defaultWslCliDistro` without a synchronous wsl.exe list on the main thread. */
export async function defaultWslCliDistroAsync(): Promise<string | null> {
  return defaultWslDistroOverride ?? (await listWslDistrosAsync())[0] ?? null
}

/** Use shell cd for WSL cwd: wsl.exe --cd can fail with ERROR_PATH_NOT_FOUND under Node spawning. */
export function resolveCommand(
  command: string,
  args: string[],
  cwd: string | undefined,
  wslDistroOverride?: string,
  options: {
    /** Task text must bypass path translation even when it looks like a Windows path. */
    literalArgIndices?: readonly number[]
    useWslLoginShell?: boolean
    captureLoginShellOutput?: boolean
    wslGitReadEnvironment?: WslGitReadEnvironment
    env?: NodeJS.ProcessEnv
    terminationBarrier?: boolean
    /** Pre-quoted shell expression that names the program inside WSL, replacing `command`. */
    wslShellCommand?: string
    /** Distinguish failed cd from rg's no-match exit 1. */
    cwdFailureExitCode?: number
    /** Skip Windows PATH probing for non-spawning callers (e.g. command-line length budgeting). */
    skipWindowsPathResolution?: boolean
  } = {}
): ResolvedCommand {
  if (process.platform !== 'win32') {
    return { binary: command, command, args, cwd, wsl: null, wslMode: null }
  }

  // Every Git/gh/glab run in an offline bridge project stops here, user act or not (slice 10):
  // a UNC cwd or a drive letter mapped into the distro, the same decision as the access gate.
  assertWslBridgePathOnline(cwd)
  // Distro hints route global CLI calls that have no cwd to identify a WSL guest.
  const cwdWsl = cwd ? parseWslPath(cwd) : null
  const wsl = cwdWsl ?? (wslDistroOverride ? { distro: wslDistroOverride, linuxPath: '' } : null)
  if (!wsl) {
    return {
      binary: options.skipWindowsPathResolution
        ? command
        : resolveWindowsPathExecutable(command, options.env),
      command,
      args: command === 'git' ? withWindowsLongPathGitArgs(args) : args,
      cwd,
      wsl: null,
      wslMode: null
    }
  }
  const wslExe = windowsSystem32Binary('wsl.exe')
  // Every Git/gh/glab path into a distro resolves here, whichever spawn API then runs it.
  assertWslDistroAllowed(wslExe, ['-d', wsl.distro])
  // Every WSL Git/CLI run is about to start the distro; gated polls stop trusting a 'stopped' read.
  noteWslDistroLaunched(wsl.distro)

  // Drive paths resolve in the guest, which alone knows its automount root.
  const hostCwd = cwdWsl ? null : cwd && wslDistroOverride ? cwd : null
  const cwdFailureExitCode = options.cwdFailureExitCode ?? (command === 'git' ? 128 : 1)
  const literals = new Set(options.literalArgIndices)
  const guestArgs = args.map((arg, index) =>
    literals.has(index) ? arg : translateUncArgForWsl(arg)
  )
  const guest = wslGuestShellPaths(
    hostCwd === null ? guestArgs : [hostCwd, ...guestArgs],
    cwdFailureExitCode,
    hostCwd === null ? literals : new Set([...literals].map((index) => index + 1))
  )
  const cwdWord = cwdWsl
    ? quotePosixShell(cwdWsl.linuxPath)
    : hostCwd === null
      ? null
      : guest.words[0]
  const escapedArgs = hostCwd === null ? guest.words : guest.words.slice(1)
  // WSL does not inherit unlisted Windows env vars; carry locale and non-interactive pins in the command.
  const localePrefix =
    command === 'git'
      ? `${GIT_OUTPUT_LOCALE_SHELL_PREFIX} ${wslGitObjectStorePrefix(options.env)}${wslGitCheckpointEnvPrefix(options.env)}`
      : command === 'gh'
        ? `${GH_NON_INTERACTIVE_SHELL_PREFIX}GH_TELEMETRY=${quotePosixShell(options.env?.GH_TELEMETRY ?? 'false')} `
        : ''
  const editorPrefix =
    command === 'git' && options.env?.GIT_EDITOR !== undefined
      ? `GIT_EDITOR=${quotePosixShell(options.env.GIT_EDITOR)} `
      : ''
  const escapedCommand = options.wslShellCommand ?? quotePosixShell(command)
  const invocation = `${localePrefix}${editorPrefix}${escapedCommand} ${escapedArgs.join(' ')}`
  const enterCwd = cwdWord
    ? options.cwdFailureExitCode === undefined
      ? `cd ${cwdWord} && `
      : `cd ${cwdWord} || exit ${Math.trunc(options.cwdFailureExitCode)}; `
    : ''
  const shellCmd = `${guest.prelude}${enterCwd}${invocation}`

  const wslSpawnCwd = resolveWslInteropSpawnCwd()
  if (command === 'git' && options.wslGitReadEnvironment) {
    const directArgv = [
      '/usr/bin/env',
      `PATH=${options.wslGitReadEnvironment.path}`,
      `HOME=${options.wslGitReadEnvironment.home}`,
      ...GIT_OUTPUT_LOCALE_ENV_ARGS,
      ...(options.env?.GIT_EDITOR !== undefined ? [`GIT_EDITOR=${options.env.GIT_EDITOR}`] : []),
      ...WSL_DIRECT_GIT_FORWARDED_ENV.flatMap((key) => {
        const value = wslGitForwardedEnvValue(key, options.env)
        return value !== null ? [`${key}=${value}`] : []
      }),
      options.wslGitReadEnvironment.gitPath
    ]
    // Plain argv when every path is already a guest path; a drive path needs a non-login shell to expand.
    // WSL before 2.5.4 rejects an empty --exec argument (E_INVALIDARG), so '' also needs the shell.
    const viaShell = Boolean(guest.prelude) || guestArgs.includes('')
    const guestArgv = viaShell
      ? [
          '/bin/sh',
          '-c',
          `${guest.prelude}exec ${[
            ...directArgv.map(quotePosixShell),
            ...(cwdWord ? ['-C', cwdWord] : []),
            ...escapedArgs
          ].join(' ')}`
        ]
      : [
          ...directArgv,
          ...(cwdWsl ? ['-C', cwdWsl.linuxPath] : hostCwd ? ['-C', hostCwd] : []),
          ...guestArgs
        ]
    return withWslProcessGroupTermination(
      {
        binary: wslExe,
        args: ['-d', wsl.distro, '--exec', ...guestArgv],
        cwd: wslSpawnCwd,
        wsl,
        wslMode: 'direct-git'
      },
      options.terminationBarrier
    )
  }

  const base = { binary: wslExe, cwd: wslSpawnCwd, wsl }
  if (options.useWslLoginShell) {
    // Fence only buffered reads: login rc output contaminates stdout, but markers would corrupt streaming records.
    if (options.captureLoginShellOutput) {
      const captured = buildWslCapturedLoginShellCommand(shellCmd)
      return withWslProcessGroupTermination(
        {
          ...base,
          args: buildWslExecArgs(wsl.distro, ['sh', '-lc', captured.command]),
          wslMode: 'login-shell',
          captured
        },
        options.terminationBarrier
      )
    }
    return withWslProcessGroupTermination(
      {
        ...base,
        args: buildWslExecArgs(wsl.distro, ['sh', '-lc', buildWslLoginShellCommand(shellCmd)]),
        wslMode: 'login-shell'
      },
      options.terminationBarrier
    )
  }

  return withWslProcessGroupTermination(
    {
      ...base,
      args: buildWslExecArgs(wsl.distro, ['bash', '-c', shellCmd]),
      wslMode: 'non-login-shell'
    },
    options.terminationBarrier
  )
}

/** Async counterpart of `resolveCommand` that avoids main-thread sync PATH probing on Windows. */
export async function resolveCommandAsync(
  command: string,
  args: string[],
  cwd: string | undefined,
  wslDistroOverride?: string,
  options: Parameters<typeof resolveCommand>[4] = {}
): Promise<ResolvedCommand> {
  const resolved = resolveCommand(command, args, cwd, wslDistroOverride, {
    ...options,
    skipWindowsPathResolution: true
  })
  if (
    process.platform !== 'win32' ||
    resolved.wsl !== null ||
    options.skipWindowsPathResolution ||
    !isBareWindowsExecutable(resolved.binary)
  ) {
    return resolved
  }
  return {
    ...resolved,
    binary: await resolveWindowsPathExecutableAsync(resolved.binary, options.env)
  }
}

function withWslProcessGroupTermination(
  command: ResolvedCommand,
  enabled: boolean | undefined
): ResolvedCommand {
  if (!enabled || !command.wsl) {
    return command
  }
  const execIndex = command.args.indexOf('--exec')
  if (execIndex === -1) {
    return command
  }
  const termination = createWslProcessGroupTermination(command.wsl.distro)
  return {
    ...command,
    args: [
      ...command.args.slice(0, execIndex + 1),
      ...termination.wrapGuestArgs(command.args.slice(execIndex + 1))
    ],
    termination
  }
}

export { withWslPreparation } from './wsl-command-env-prefix'
