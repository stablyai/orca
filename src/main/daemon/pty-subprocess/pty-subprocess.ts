import type { PtyCreationDisposition } from '../../../shared/terminal/pty/lifecycle/pty-creation-disposition'
import { TerminalCreationWork } from '../terminal-host/terminal-creation-work'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import { normalizePtySize } from '../protocol/daemon-pty-size'
import { TerminalAttachCanceledError } from '../protocol/daemon-errors'
import { createDaemonPtyEnvironment } from './spawn-environment'
import { createPtyShellLaunchPlan } from './shell-launch-plan'
import { spawnNativeDaemonPty, type SpawnedDaemonPty } from './native-pty-spawn'
import {
  formatPtySpawnError,
  preflightPtySpawn,
  preflightPtySpawnHealth,
  runPtySpawnHealthProbe
} from './spawn-preflight'
import { createDaemonPtySubprocessHandle } from './subprocess-handle'
import { noteTerminalRuntimeReleaseUser } from '../../node-runtime/managed-runtime-release-users'
import type { StartupCommandDelivery } from '../../../shared/agent-launch/startup/codex-startup-delivery'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  ptyProgramLaunchedPaths,
  type PtyProgramLaunch
} from '../../../shared/terminal/pty/launch/pty-program-launch'
import { programPtyEnvironment } from '../../providers/pty/program-pty-environment'
import { resolveSafePtyDefaultCwd } from '../../providers/working-directory/default-cwd'

const PTY_SPAWN_HEALTH_RETRY_ATTEMPTS = 2

export type PtySubprocessOptions = {
  sessionId: string
  cols: number
  rows: number
  cwd?: string
  env?: Record<string, string>
  envToDelete?: string[]
  command?: string
  /** Runs this program as the PTY process; its env is `env` alone, never the daemon's. */
  program?: PtyProgramLaunch
  onProgramDispatched?: () => void
  startupCommandDelivery?: StartupCommandDelivery
  launchAgent?: TuiAgent
  shellOverride?: string
  /** Unix interactive profile args are ignored for command and agent launches. */
  terminalShellArgs?: string[]
  terminalWindowsWslDistro?: string | null
  terminalWindowsPowerShellImplementation?: 'auto' | 'powershell.exe' | 'pwsh.exe'
  onCreationDisposition?: (disposition: PtyCreationDisposition) => void
  assertCreateAllowed?: () => void
  isCanceled?: () => boolean
  /** Aborts in-progress cwd validation; `isCanceled` is only polled between steps. */
  cancelSignal?: AbortSignal
  onMacosTccSpawnStrategy?: (strategy: 'wrapped' | 'direct') => void
}

export async function checkPtySpawnHealth(): Promise<void> {
  if (!preflightPtySpawnHealth()) {
    return
  }
  let lastError: unknown
  for (let attempt = 1; attempt <= PTY_SPAWN_HEALTH_RETRY_ATTEMPTS; attempt++) {
    try {
      await runPtySpawnHealthProbe()
      return
    } catch (error) {
      lastError = error
      if (attempt < PTY_SPAWN_HEALTH_RETRY_ATTEMPTS) {
        console.warn(
          `[daemon] PTY spawn health probe attempt ${attempt} failed; retrying`,
          error instanceof Error ? error.message : error
        )
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/** Plan first so validation uses the host or WSL cwd that spawn will actually use. */
export async function createPtySubprocess(opts: PtySubprocessOptions): Promise<SubprocessHandle> {
  const work = new TerminalCreationWork()
  try {
    const size = normalizePtySize(opts.cols, opts.rows)
    const program = opts.program
    const env = program
      ? programPtyEnvironment(opts.env, opts.envToDelete)
      : createDaemonPtyEnvironment(opts)
    const cwd = opts.cwd ?? resolveSafePtyDefaultCwd()
    const launch = program
      ? {
          shellPath: program.file,
          shellArgs: program.args,
          spawnCwd: cwd,
          validationCwd: cwd,
          windowsFallbackAttempts: [],
          startupCommandDeliveredInShellArgs: false,
          startupAgentRecognition: null
        }
      : createPtyShellLaunchPlan(opts, env)

    await preflightPtySpawn({
      validationCwd: launch.validationCwd,
      cwdWasExplicit: opts.cwd !== undefined,
      sessionId: opts.sessionId,
      ...(opts.cancelSignal ? { signal: opts.cancelSignal } : {})
    })
    if (opts.isCanceled?.()) {
      throw new TerminalAttachCanceledError(opts.sessionId)
    }

    let spawned: SpawnedDaemonPty
    try {
      spawned = await spawnNativeDaemonPty({
        creationWork: work,
        assertCreateAllowed: opts.assertCreateAllowed,
        shellPath: launch.shellPath,
        shellArgs: launch.shellArgs,
        spawnCwd: launch.spawnCwd,
        env,
        cols: size.cols,
        rows: size.rows,
        windowsFallbackAttempts: launch.windowsFallbackAttempts,
        // User-configured shell args can carry a command (`pwsh -Command ...`); never respawn those.
        primaryArgsRespawnSafe:
          !program && !launch.startupCommandDeliveredInShellArgs && !opts.terminalShellArgs?.length,
        ...(program ? { exactProgram: true as const } : {}),
        onProgramDispatched: opts.onProgramDispatched,
        onMacosTccSpawnStrategy: opts.onMacosTccSpawnStrategy,
        ...(opts.cancelSignal ? { signal: opts.cancelSignal } : {})
      })
    } catch (error) {
      // A cancel that lands while ConPTY's startup is awaited is a cancel, not a spawn failure.
      if (opts.cancelSignal?.aborted) {
        throw new TerminalAttachCanceledError(opts.sessionId)
      }
      if (process.platform === 'win32') {
        throw formatPtySpawnError(error, launch.shellPath, launch.spawnCwd)
      }
      throw error
    }

    // Recorded here too: the shell outlives an app that quits before writing its own record.
    noteTerminalRuntimeReleaseUser(
      env,
      program ? ptyProgramLaunchedPaths(program) : [spawned.shellPath, ...launch.shellArgs],
      spawned.process.pid
    )
    return createDaemonPtySubprocessHandle({
      process: spawned.process,
      physicalOwner: spawned.physicalOwner,
      shellPath: spawned.shellPath,
      spawnCwd: spawned.spawnCwd,
      env,
      startupCommandDeliveredInShellArgs:
        spawned.startupCommandDeliveredInShellArgs ?? launch.startupCommandDeliveredInShellArgs,
      reportsChildExitStatus: spawned.reportsChildExitStatus,
      requestedCwd: opts.cwd,
      sessionId: opts.sessionId,
      startupAgentRecognition: launch.startupAgentRecognition,
      // Claimed here, synchronously with the handle's own subscription, so no event falls between.
      ...(spawned.claimStartupEvents ? { startupEvents: spawned.claimStartupEvents() } : {})
    })
  } finally {
    await work.finish()
    opts.onCreationDisposition?.(await work.completion)
  }
}
