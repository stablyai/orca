import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { forkProcess, type ForkSpec } from '@orca/process-host/fork-process'
import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { resolveRustPtyHostBinary } from '../../pty/rust-pty-host/rust-pty-binary-path'
import {
  isBunAotExecutable,
  isBunCompiledExecutable,
  isBunStandaloneRuntime
} from '#shared/runtime/bun-compiled-executable'
import { deleteEnvKeys } from '#shared/runtime/install-sibling-require'
import {
  DAEMON_JIT_HELPERS,
  desktopAppResourcesPathEnv,
  ORCA_DESKTOP_BUN_AOT_RUNTIME_ENV
} from '#shared/runtime/desktop-bun-aot-runtime'
import {
  buildOrcaInternalChildArgs,
  resolveOrcaInternalChildName
} from '#shared/runtime/orcad-internal-child'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import { removeOrcaVirtualDisplayEnv } from '#shared/agent-launch/startup/parent-agent-session-env'
import { setBunAotHelperSwitch } from '../../bun-runtime/bun-aot-runtime-health'
import { hostMallocTunablesDaemonEnv } from '../../memory/host-malloc-tunables'
import {
  appImageDaemonIdentityPath,
  buildAppImageDaemonCommand,
  type AppImageDaemonLaunch
} from '../executable-host/linux/daemon-appimage-launch'
import { buildDurableDaemonScopeCommand } from '../process-scopes/daemon-cgroup-scope'
import {
  buildAppImageGenerationDaemonCommand,
  type AppImageGenerationDaemonLaunch
} from '../executable-host/linux/daemon-appimage-generation-launch'
import { daemonLogArgs } from './daemon-launch-paths'
import { aotRuntimeCopyGap } from './daemon-aot-runtime-copy'
import {
  isWindowsBundledInstallTreeAotPath,
  resolveAotDaemonExecutablePath,
  resolveDaemonBunAotRuntimePath,
  resolveTerminalDaemonJitRuntimePath
} from './daemon-aot-runtime-relocation'
import type { NodePartnerDaemonHost } from '../executable-host/linux/orcad-node-partner-daemon'
import { TERMINAL_SPAWN_ADMISSION_ARG } from '../admission/terminal-spawn-admission-mode'
import { FD_CLOSING_EXEC_ARGS } from './daemon-fd-closing-exec'
import { appImageEphemeralRootOf } from '#shared/desktop-distribution/appimage/appimage-ephemeral-root'
import { runningAppImageGenerationEnv } from '../../cli/appimage/appimage-running-generation'

export { resolveAotDaemonExecutablePath }
export { DAEMON_CHILD_STARTUP_TIMEOUT_MS } from './daemon-startup-timeout'

// Cap young generation so idle polling does not grow into a 32-64 MB semi-space pair.
export const DAEMON_V8_FLAGS = ['--max-semi-space-size=4'] as const
export type DaemonChildSpawnOptions = {
  entryPath: string
  forkEntryPath: string
  relocatedExecPath?: string
  /** Linux AppImage: exec the AppImage file so the daemon owns its mount. */
  appImage?: AppImageDaemonLaunch
  /** Linux AppImage: run the bundled Node inside the extracted copy, off every mount. */
  extractedGeneration?: AppImageGenerationDaemonLaunch
  userDataPath: string
  socketPath: string
  tokenPath: string
  pidPath: string
  launchNonce: string
  macosLoginSessionWatch: boolean
  spawnAdmission?: 'observe' | 'enforce'
  /** Defaults to 10 s (30 s on Windows for antivirus cold starts); callers may override. */
  startupTimeoutMs?: number
  /** Linux Bun servers: the Node of the slot installed beside them, which then runs the daemon. */
  nodePartnerExecPath?: string
  /** Linux Bun servers whose own Bun runs the daemon: the Node host that takes over if it does not start. */
  nodeFallback?: NodePartnerDaemonHost
  /** Linux: the helper that execs the outermost command with only stdio and the IPC fd. */
  fdClosingExec?: string
  /** Resolved `orca-terminal-host` path passed to external Bun AOT daemons (which lack Electron's resourcesPath). */
  rustPtyHostBin?: string
  /** Windows: durable userData copy of a bundled Bun AOT binary, outside the NSIS install directory. */
  relocatedAotRuntimePath?: string
  /** Opt out of the desktop Bun AOT binary (used by fail-open fallback when AOT startup fails). */
  disableDesktopBunAot?: boolean
  /** Synchronous pre-spawn guard invoked right before creating the child process after async prep/probes. */
  beforeSpawn?: () => void
}

export function buildDaemonScriptArgs(
  options: Omit<DaemonChildSpawnOptions, 'forkEntryPath' | 'relocatedExecPath'>,
  spawnerExecPath = process.execPath
): string[] {
  const {
    socketPath,
    tokenPath,
    pidPath,
    launchNonce,
    entryPath,
    appImage,
    extractedGeneration,
    macosLoginSessionWatch
  } = options
  if (!pidPath.trim() || !launchNonce.trim()) {
    throw new Error('Daemon launch requires non-empty pidPath and launchNonce')
  }
  return [
    '--socket',
    socketPath,
    '--token',
    tokenPath,
    '--pid-record',
    pidPath,
    '--launch-nonce',
    launchNonce,
    '--entry-path',
    extractedGeneration?.identityPath ??
      (appImage ? appImageDaemonIdentityPath(appImage) : entryPath),
    '--app-version',
    getAppEnvironment().getVersion(),
    '--spawner-exec-path',
    spawnerExecPath,
    ...(macosLoginSessionWatch ? ['--login-session-watch'] : []),
    ...(options.spawnAdmission === 'enforce' ? [TERMINAL_SPAWN_ADMISSION_ARG, 'enforce'] : []),
    ...daemonLogArgs()
  ]
}

export async function resolveAotDaemonRustPtyHostBin(
  forkEntryPath: string,
  relocatedExecPath?: string
): Promise<string | undefined> {
  if (!resolveDaemonBunAotRuntimePath(forkEntryPath)) {
    return undefined
  }
  if (relocatedExecPath && process.platform === 'win32') {
    const relocatedBin = join(
      dirname(relocatedExecPath),
      'resources',
      'bin',
      'orca-terminal-host.exe'
    )
    try {
      await access(relocatedBin)
      return relocatedBin
    } catch {
      // Fall back to the standard install-tree binary lookup.
    }
  }
  return (await resolveRustPtyHostBinary()) ?? undefined
}

type DaemonAotRuntimeOptions = Pick<
  DaemonChildSpawnOptions,
  | 'forkEntryPath'
  | 'relocatedExecPath'
  | 'relocatedAotRuntimePath'
  | 'appImage'
  | 'extractedGeneration'
  | 'disableDesktopBunAot'
  | 'nodePartnerExecPath'
  | 'rustPtyHostBin'
>

function resolveEffectiveDesktopAotDaemonRuntime(options: DaemonAotRuntimeOptions): string | null {
  if (
    options.disableDesktopBunAot ||
    isBunCompiledExecutable() ||
    options.appImage ||
    options.extractedGeneration
  ) {
    return null
  }
  // Bun cannot load node-pty, so without a durable host an AppImage's terminals need Node.
  if (
    process.platform === 'linux' &&
    !options.rustPtyHostBin &&
    resolveOrcaInternalChildName(options.forkEntryPath) === 'daemon-entry' &&
    appImageEphemeralRootOf(process.execPath) !== null
  ) {
    return null
  }
  const desktopAotRuntime = resolveDaemonBunAotRuntimePath(options.forkEntryPath)
  if (!desktopAotRuntime) {
    return null
  }
  if (options.relocatedAotRuntimePath) {
    return options.relocatedAotRuntimePath
  }
  // Never run a detached Windows daemon directly from the NSIS install tree.
  if (isWindowsBundledInstallTreeAotPath(desktopAotRuntime)) {
    if (resolveOrcaInternalChildName(options.forkEntryPath) === 'daemon-entry') {
      const jitHelper = resolveTerminalDaemonJitRuntimePath(options.forkEntryPath)
        ? DAEMON_JIT_HELPERS[process.platform]
        : undefined
      setBunAotHelperSwitch(
        jitHelper ? 'jit_daemon' : 'daemon',
        jitHelper ?? 'terminal-daemon',
        aotRuntimeCopyGap()
      )
    }
    return null
  }
  return desktopAotRuntime
}

export function usesBunAotForDaemonChild(options: DaemonAotRuntimeOptions): boolean {
  const desktopAotRuntime = resolveEffectiveDesktopAotDaemonRuntime(options)
  return (
    (isBunAotExecutable() || desktopAotRuntime !== null) &&
    !options.appImage &&
    !options.extractedGeneration &&
    !options.nodePartnerExecPath &&
    resolveOrcaInternalChildName(options.forkEntryPath) !== null
  )
}

/** The daemon with its own switch answers for its own failures; every other launch shares the `daemon` role. */
export function daemonBunAotRole(
  options: Parameters<typeof usesBunAotForDaemonChild>[0] &
    Pick<DaemonChildSpawnOptions, 'nodeFallback'>
): 'daemon' | 'jit_daemon' | null {
  if (options.extractedGeneration?.bunRuntimePath) {
    return 'jit_daemon'
  }
  if (!usesBunAotForDaemonChild(options)) {
    return null
  }
  return options.nodeFallback || resolveTerminalDaemonJitRuntimePath(options.forkEntryPath)
    ? 'jit_daemon'
    : 'daemon'
}

/** Wrappers inherit readiness IPC; use the daemon's self-reported identity, not the wrapper PID. */
export function spawnDaemonChildProcess(
  options: DaemonChildSpawnOptions,
  useDurableScope: boolean
): ChildProcess {
  const {
    forkEntryPath,
    appImage,
    extractedGeneration,
    nodePartnerExecPath,
    userDataPath,
    launchNonce,
    fdClosingExec
  } = options
  const relocatedExecPath = nodePartnerExecPath ?? options.relocatedExecPath
  const scriptArgs = buildDaemonScriptArgs(options)
  const desktopAotRuntime = resolveEffectiveDesktopAotDaemonRuntime(options)
  const internalChild = usesBunAotForDaemonChild(options)
    ? resolveOrcaInternalChildName(forkEntryPath)
    : null
  const daemonV8Flags =
    'bun' in process.versions && !nodePartnerExecPath ? [] : [...DAEMON_V8_FLAGS]
  // Plain Node avoids Electron display initialization interfering with node-pty spawn-helper.
  const daemonEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    ...(isBunCompiledExecutable() && !internalChild && !nodePartnerExecPath
      ? { BUN_BE_BUN: '1' }
      : {}),
    ...hostMallocTunablesDaemonEnv(),
    // The detached daemon lacks AppEnvironment; rcfiles must stay outside swept temporary directories.
    ORCA_USER_DATA_PATH: userDataPath,
    ...(!extractedGeneration && resolveOrcaInternalChildName(forkEntryPath) === 'daemon-entry'
      ? runningAppImageGenerationEnv()
      : {}),
    ...(desktopAotRuntime !== null && options.rustPtyHostBin && !process.env.ORCA_TERMINAL_HOST_BIN
      ? { ORCA_TERMINAL_HOST_BIN: options.rustPtyHostBin }
      : {}),
    ...(desktopAotRuntime !== null ? desktopAppResourcesPathEnv(relocatedExecPath) : {})
  }
  deleteEnvKeys(daemonEnv, [ORCA_DESKTOP_BUN_AOT_RUNTIME_ENV])
  if (isBunStandaloneRuntime() || desktopAotRuntime !== null) {
    deleteEnvKeys(daemonEnv, internalChild ? ['BUN_OPTIONS', 'BUN_BE_BUN'] : ['BUN_OPTIONS'])
    if (internalChild) {
      daemonEnv.BUN_OPTIONS = '--smol'
    }
  }
  // Every PTY inherits this environment (#21119).
  removeChromiumDisabledSessionBus(daemonEnv)
  removeOrcaVirtualDisplayEnv(daemonEnv)
  // Use durable cwd: detached daemons outlive their dev worktrees.
  // Detach from Electron; ignore stdout to allow exit and pipe stderr for startup failures.
  const childOptions: Pick<ForkSpec, 'cwd' | 'detached' | 'stdio'> = {
    cwd: userDataPath,
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  }
  const unwrapped = !useDurableScope && !appImage && !extractedGeneration
  if (unwrapped && !fdClosingExec && !internalChild) {
    return forkProcess({
      ...childOptions,
      modulePath: forkEntryPath,
      args: scriptArgs,
      // Keep the byte-identical Orca.exe outside the updater's kill zone.
      ...(relocatedExecPath ? { execPath: relocatedExecPath } : {}),
      execArgv: [...process.execArgv, ...daemonV8Flags],
      env: daemonEnv
    })
  }
  const scopeArgs = useDurableScope ? ['--fresh-daemon-scope'] : []
  const direct = extractedGeneration
    ? buildExtractedDaemonCommand(extractedGeneration, [...scriptArgs, ...scopeArgs], daemonEnv)
    : appImage
      ? buildAppImageDaemonCommand(appImage, [...scriptArgs, ...scopeArgs], daemonEnv)
      : internalChild
        ? {
            command: desktopAotRuntime ?? relocatedExecPath ?? process.execPath,
            args: buildOrcaInternalChildArgs(internalChild, [...scriptArgs, ...scopeArgs]),
            env: daemonEnv
          }
        : {
            command: relocatedExecPath ?? process.execPath,
            args: [
              // The fork this replaces passed main's execArgv.
              ...(unwrapped ? process.execArgv : []),
              ...daemonV8Flags,
              forkEntryPath,
              ...scriptArgs,
              ...scopeArgs
            ],
            env: daemonEnv
          }
  const scoped = useDurableScope
    ? buildDurableDaemonScopeCommand(direct.command, direct.args, launchNonce, direct.env)
    : direct
  // Outermost, so neither systemd-run nor the AppImage runtime's FUSE server holds main's fds.
  return spawnProcess({
    ...childOptions,
    program: fdClosingExec ?? scoped.command,
    args: fdClosingExec ? [...FD_CLOSING_EXEC_ARGS, scoped.command, ...scoped.args] : scoped.args,
    env: scoped.env
  })
}

// The AppImage `-e` bootstrap path is left alone: AppRun owns that argv shape.
function buildExtractedDaemonCommand(
  launch: AppImageGenerationDaemonLaunch,
  args: string[],
  env: NodeJS.ProcessEnv
): ReturnType<typeof buildAppImageGenerationDaemonCommand> {
  if (launch.bunRuntimePath) {
    const bunEnv: NodeJS.ProcessEnv = { ...env, BUN_OPTIONS: '--smol' }
    deleteEnvKeys(bunEnv, ['BUN_BE_BUN'])
    return buildAppImageGenerationDaemonCommand(launch, args, bunEnv)
  }
  const command = buildAppImageGenerationDaemonCommand(launch, args, env)
  return { ...command, args: [...DAEMON_V8_FLAGS, ...command.args] }
}
