import { randomUUID } from 'node:crypto'
import { noteTerminalRuntimeReleaseUser } from '../../node-runtime/managed-runtime-release-users'
import {
  isExactPtyProgram,
  ptyProgramLaunchedPaths
} from '../../../shared/terminal/pty/launch/pty-program-launch'
import { win32 as pathWin32 } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { JCODE_RUNTIME_DIR_ENV_KEY } from '../../../shared/agent-launch/startup/jcode-runtime-dir'
import { SessionNotFoundError } from '../../daemon/protocol/daemon-errors'
import { prepareMacosTccLoginShell } from '../shell-launch/macos/tcc-login-shell'
import { finalizeLocalPtySpawnEnvironment } from './local-pty-finalize-environment'
import { normalizeLocalCallerSessionId } from './local-pty-launch-context'
import { createLocalPtyLaunchPlan, DeferredLocalPtyLaunchPlan } from './local-pty-launch-plan'
import { holdPassiveRestoreOfStoppedWslDistro } from '../../daemon/providers/wsl/daemon-wsl-passive-restore-hold'
import type { LocalPtyProviderOptions } from './local-pty-provider-types'
import {
  validateWorkingDirectory,
  WorkingDirectoryValidationAbortedError
} from '../working-directory/validation'
import { allocatePtyId, ptyShutdownOperations } from './local-pty-provider-state'
import { activateLocalPtySession } from './local-pty-session-activation'
import {
  buildLocalPtySpawnEnvironment,
  enforceLocalPtySpawnEnvironmentOverrides
} from './local-pty-spawn-environment'
import {
  runCancelableLocalPtySpawn,
  reattachLocalPty,
  reserveLocalPtySpawn
} from './local-pty-spawn-state'
import { loadLocalPtyRuntimeSpawn } from './local-pty-runtime-spawn'
import { destroyPtyProcess } from './local-pty-termination'
import { updateHistoryEnvForFallback } from '../../pty/history/terminal-history'
import type { PtySpawnOptions } from '../pty/provider-contract'
import { programPtyEnvironment } from '../pty/program-pty-environment'
import { programLocalPtyLaunchPlan } from './local-pty-program-launch-plan'
import type { PtySpawnResult } from '../pty/spawn-result'

export async function spawnLocalPty(
  args: PtySpawnOptions,
  getOptions: () => LocalPtyProviderOptions
): Promise<PtySpawnResult> {
  const reattachId = normalizeLocalCallerSessionId(args.sessionId, args.attachOnly === true)
  if (reattachId) {
    const pendingShutdown = ptyShutdownOperations.get(reattachId)
    if (pendingShutdown) {
      await pendingShutdown.promise
    }
    const existing = reattachLocalPty(reattachId, args.cols, args.rows)
    if (existing) {
      return existing
    }
  }
  if (args.attachOnly) {
    throw new SessionNotFoundError(args.sessionId ?? '')
  }
  const jcodeRuntimeDir = args.env?.[JCODE_RUNTIME_DIR_ENV_KEY]
  if (jcodeRuntimeDir) {
    try {
      await mkdir(jcodeRuntimeDir, { recursive: true })
    } catch {
      // Runtime-dir failure must not block ordinary shells; let jcode choose its own default.
      delete args.env?.[JCODE_RUNTIME_DIR_ENV_KEY]
    }
  }
  const id = allocatePtyId(reattachId ?? undefined, args.worktreeId)
  return runCancelableLocalPtySpawn(id, async (throwIfCanceled, cancellation) => {
    const incarnationId = randomUUID()
    // A program runs as given: no shell plan, host env, history or startup command.
    if (args.program && !isExactPtyProgram(args.program)) {
      throw new Error('Invalid program spawn')
    }
    let plan = args.program
      ? programLocalPtyLaunchPlan(args, args.program)
      : createLocalPtyLaunchPlan(args, getOptions)
    if (plan instanceof DeferredLocalPtyLaunchPlan) {
      const available = await plan.availability
      throwIfCanceled()
      plan = plan.finish(available)
    }
    throwIfCanceled()
    // Daemon-off (the daemon failed to start) a restore spawns here: same E9 hold as the daemon's.
    await holdPassiveRestoreOfStoppedWslDistro(args, plan.launchWslDistro ?? undefined)
    throwIfCanceled()
    if (args.prevalidatedCwd !== plan.validationCwd) {
      try {
        await validateWorkingDirectory(plan.validationCwd, cancellation)
      } catch (error) {
        // Shared validation may continue for other waiters; surface this spawn cancellation independently.
        if (error instanceof WorkingDirectoryValidationAbortedError) {
          throwIfCanceled()
        }
        throw error
      }
      throwIfCanceled()
    }
    const envResult = args.program
      ? programPtyEnvironment(args.env, args.envToDelete)
      : buildLocalPtySpawnEnvironment({ id, spawn: args, getOptions, plan })
    const finalEnv = envResult instanceof Promise ? await envResult : envResult
    throwIfCanceled()
    if (!args.program) {
      enforceLocalPtySpawnEnvironmentOverrides(args, finalEnv)
    }
    const historyResult = args.program
      ? undefined
      : finalizeLocalPtySpawnEnvironment({ spawn: args, getOptions, plan, env: finalEnv })

    const fallbackHistory = historyResult?.historyDir ? historyResult : undefined
    const [spawn] = await Promise.all([loadLocalPtyRuntimeSpawn(), prepareMacosTccLoginShell()])
    return reserveLocalPtySpawn(id, async () => {
      const checkCanceled = (): void => {
        throwIfCanceled()
        if (args.signal?.aborted) {
          throw new Error('client_disconnected')
        }
      }
      checkCanceled()
      // Preflight can yield to a same-id winner; attach before creating another shell.
      const concurrentWinner = reattachId ? reattachLocalPty(id, args.cols, args.rows) : null
      if (concurrentWinner) {
        return concurrentWinner
      }
      const pendingSpawn = spawn({
        shellPath: plan.shellPath,
        shellArgs: plan.shellArgs,
        cols: args.cols,
        rows: args.rows,
        cwd: plan.effectiveCwd,
        env: finalEnv,
        termName: finalEnv.TERM,
        signal: args.signal ? AbortSignal.any([args.signal, cancellation]) : cancellation,
        getShellReadyConfig: plan.getFallbackShellReadyConfig,
        preLaunchEnv: plan.primaryPreLaunchEnv,
        // Correct fallback HISTFILE before spawn; zsh_history cannot serve a bash fallback.
        onBeforeFallbackSpawn: fallbackHistory
          ? (env, fallbackShell) => updateHistoryEnvForFallback(env, fallbackShell, fallbackHistory)
          : undefined,
        windowsFallbackAttempts: plan.windowsFallbackAttempts,
        ...(args.program ? { program: args.program } : {})
      })
      const spawnResult = pendingSpawn instanceof Promise ? await pendingSpawn : pendingSpawn
      try {
        checkCanceled()
      } catch (error) {
        try {
          spawnResult.process.kill('SIGKILL')
        } finally {
          destroyPtyProcess(spawnResult.process)
        }
        throw error
      }
      args.onPtySpawnCommitted?.()
      plan.shellPath = spawnResult.shellPath
      // The winning Windows fallback may embed startup in argv; its flag prevents duplicate stdin delivery.
      if (spawnResult.startupCommandDeliveredInShellArgs !== undefined) {
        plan.startupCommandDeliveredInShellArgs = spawnResult.startupCommandDeliveredInShellArgs
      }
      if (args.command && plan.getFallbackShellReadyConfig) {
        plan.shellReadyLaunch = plan.getFallbackShellReadyConfig(plan.shellPath)
      }

      if (process.platform !== 'win32' && !args.program) {
        finalEnv.SHELL = plan.shellPath
      }

      const proc = spawnResult.process
      noteTerminalRuntimeReleaseUser(
        finalEnv,
        args.program ? ptyProgramLaunchedPaths(args.program) : [plan.shellPath, ...plan.shellArgs],
        proc.pid
      )
      const spawnedShellIsWsl =
        process.platform === 'win32' &&
        pathWin32.basename(plan.shellPath).toLowerCase() === 'wsl.exe'
      const spawnedWslDistro = spawnedShellIsWsl
        ? (plan.launchWslDistro ?? undefined)
        : process.platform === 'win32'
          ? null
          : undefined
      const session = activateLocalPtySession({
        id,
        incarnationId,
        spawn: args,
        getOptions,
        plan,
        env: finalEnv,
        proc,
        reportsChildExitStatus: spawnResult.reportsChildExitStatus !== false,
        spawnedWslDistro
      })
      return { ...session, releaseUsersRecorded: true }
    })
  })
}
