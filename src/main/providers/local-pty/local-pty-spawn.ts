import * as hooks from '../../agent-hooks/installation/managed-agent-hook-status-report'
import { isHostStoppingOrShuttingDown } from '../../startup/quit/host-shutdown-state'
import {
  isDaemonRestartInFlight,
  LocalPtyProviderChangedError
} from '../../daemon/providers/lifecycle/daemon-restart-state'
import { randomUUID } from 'node:crypto'
import { noteTerminalRuntimeReleaseUser } from '../../node-runtime/managed-runtime-release-users'
import { win32 as pathWin32 } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { JCODE_RUNTIME_DIR_ENV_KEY } from '../../../shared/agent-launch/startup/jcode-runtime-dir'
import { SessionNotFoundError } from '../../daemon/protocol/daemon-errors'
import { isInheritedVsCodeGitAskpassDead } from '../../pty/shell-startup/vscode-git-askpass-env'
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
import { loadHeadlessEmulator } from '../../daemon/emulation/headless-emulator-loader'
import { loadLocalPtyRuntimeSpawn } from './local-pty-runtime-spawn'
import { destroyPtyProcess } from './local-pty-termination'
import { updateHistoryEnvForFallback } from '../../pty/history/terminal-history'
import type { PtySpawnOptions } from '../pty/provider-contract'
import type { PtySpawnResult } from '../pty/spawn-result'

export async function spawnLocalPty(
  args: PtySpawnOptions,
  getOptions: () => LocalPtyProviderOptions
): Promise<PtySpawnResult> {
  if (isHostStoppingOrShuttingDown()) {
    throw new Error('Local terminal startup canceled')
  }
  if (isDaemonRestartInFlight()) {
    throw new LocalPtyProviderChangedError()
  }
  const reattachId = normalizeLocalCallerSessionId(args.sessionId, args.attachOnly === true)
  if (args.attachOnly && !reattachId) {
    throw new SessionNotFoundError(args.sessionId ?? '')
  }
  const id = allocatePtyId(reattachId ?? undefined, args.worktreeId)
  let cleanupStaging: (() => void) | undefined
  let handedOffStaging = false
  // Reserve before any await so daemon restart/uninstall cancellation sees and drains every in-flight local spawn.
  return runCancelableLocalPtySpawn(id, async (throwIfCanceled, cancellation) => {
    if (reattachId) {
      const pendingShutdown = ptyShutdownOperations.get(reattachId)
      if (pendingShutdown) {
        await pendingShutdown.promise
        throwIfCanceled()
      }
      const existing = reattachLocalPty(reattachId, args.cols, args.rows)
      if (existing) {
        return existing
      }
    }
    if (args.attachOnly) {
      throw new SessionNotFoundError(args.sessionId ?? '')
    }
    throwIfCanceled()
    const emulatorReady = loadHeadlessEmulator()
    // Preflight can fail or be canceled before the native launch awaits this promise.
    void emulatorReady.catch(() => {})
    const jcodeRuntimeDir = args.env?.[JCODE_RUNTIME_DIR_ENV_KEY]
    if (jcodeRuntimeDir) {
      try {
        await mkdir(jcodeRuntimeDir, { recursive: true })
      } catch {
        // Runtime-dir failure must not block ordinary shells; let jcode choose its own default.
        delete args.env?.[JCODE_RUNTIME_DIR_ENV_KEY]
      }
      throwIfCanceled()
    }
    const incarnationId = randomUUID()
    let plan = createLocalPtyLaunchPlan(args, getOptions)
    if (plan instanceof DeferredLocalPtyLaunchPlan) {
      const resolved = await plan.pending
      throwIfCanceled()
      plan = plan.finish(resolved)
    }
    cleanupStaging = () => plan.startupCommandStaging?.cleanup()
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
    const vsCodeGitAskpassDead = await isInheritedVsCodeGitAskpassDead()
    throwIfCanceled()
    const plugins: hooks.PluginPreparation = { files: {} }
    const envResult = hooks.preparingPlugins.run(plugins, buildLocalPtySpawnEnvironment, {
      id,
      spawn: args,
      getOptions,
      plan,
      vsCodeGitAskpassDead
    })
    const finalEnv = envResult instanceof Promise ? await envResult : envResult
    throwIfCanceled()
    enforceLocalPtySpawnEnvironmentOverrides(args, finalEnv)
    const historyResult = finalizeLocalPtySpawnEnvironment({
      spawn: args,
      getOptions,
      plan,
      env: finalEnv
    })

    const fallbackHistory = historyResult?.historyDir ? historyResult : undefined
    const [spawn] = await Promise.all([
      loadLocalPtyRuntimeSpawn(),
      prepareMacosTccLoginShell(),
      emulatorReady
    ])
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
        plan.startupCommandStaging?.cleanup()
        plan.startupCommandStaging = undefined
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
        startupCommandStaging: plan.startupCommandStaging,
        getShellReadyConfig: plan.getFallbackShellReadyConfig,
        preLaunchEnv: plan.primaryPreLaunchEnv,
        // Correct fallback HISTFILE before spawn; zsh_history cannot serve a bash fallback.
        onBeforeFallbackSpawn: fallbackHistory
          ? (env, fallbackShell) => updateHistoryEnvForFallback(env, fallbackShell, fallbackHistory)
          : undefined,
        windowsFallbackAttempts: plan.windowsFallbackAttempts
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
      if (spawnResult.startupCommandStaging !== plan.startupCommandStaging) {
        plan.startupCommandStaging?.cleanup()
        plan.startupCommandStaging = spawnResult.startupCommandStaging
      }
      // The winning Windows fallback may embed startup in argv; its flag prevents duplicate stdin delivery.
      if (spawnResult.startupCommandDeliveredInShellArgs !== undefined) {
        plan.startupCommandDeliveredInShellArgs = spawnResult.startupCommandDeliveredInShellArgs
      }
      if (args.command && plan.getFallbackShellReadyConfig) {
        plan.shellReadyLaunch = plan.getFallbackShellReadyConfig(plan.shellPath)
      }

      if (process.platform !== 'win32') {
        finalEnv.SHELL = plan.shellPath
      }

      const proc = spawnResult.process
      noteTerminalRuntimeReleaseUser(finalEnv, [plan.shellPath, ...plan.shellArgs], proc.pid)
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
      handedOffStaging = true
      plugins.publish?.(id)
      return { ...session, releaseUsersRecorded: true as const }
    })
  }).finally(() => {
    if (!handedOffStaging) {
      cleanupStaging?.()
    }
  })
}
