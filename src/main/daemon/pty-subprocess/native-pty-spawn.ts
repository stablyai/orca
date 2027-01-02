import type { PtyCellSize } from '#shared/terminal/pty/pty-cell-size'
import type { PtyCreationDisposition } from '#shared/terminal/pty/lifecycle/pty-creation-disposition'
import { errorMessage } from '#shared/errors/error-message'
import type { TerminalCreationWork } from '../terminal-host/terminal-creation-work'
import { createDaemonPtyPhysicalOwner } from './daemon-pty-physical-owner'
import type { DaemonPtyPhysicalOwner } from './subprocess-handle'
import { dropInheritedNiceBoost } from '@orca/process-host/native-process-spawn'
import { assertWslDistroAllowed } from '@orca/process-host/wsl-distro-allowlist'
import type * as pty from 'node-pty'
import {
  hostReportsChildExitStatus,
  wrapShellSpawnForMacosTccAttribution
} from '../../providers/shell-launch/macos/tcc-login-shell'
import {
  windowsAttemptEnv,
  type WindowsShellSpawnAttempt
} from '../../providers/shell-launch/windows/shell-fallback-chain'
import { prepareUnifiedPtyHost, spawnUnifiedPty } from '../../pty/rust-pty-host/pty-backend'
import { takePtySpawnRetirement } from '../../pty/rust-pty-host/rust-pty-spawn-retirement'
import { assignHostProcessToKillOnCloseJob } from '../../windows/windows-pty-job'
import { wrapPtySpawnInTerminalScope } from '../process-scopes/terminal-scopes-runtime'
import { spawnConptyWithInputReader, type ConptyStartupEvents } from './conpty-startup-input-reader'
import {
  StorageAdmissionError,
  assertStorageAdmissionDecisionValidForSpawn,
  createDeniedDecision,
  isStorageAdmissionDenialError,
  type StorageAdmissionDecision,
  type StorageAdmissionPlan
} from '../../storage-admission'

export type DisposableNativePty = pty.IPty & {
  destroy?: () => void
  signalProcess?: (signal: string) => void
  fencedWrite?: (expectedFgPgid: number, data: string) => void
  // node-pty emits these when its master stream retires; writes then become silent no-ops.
  on?: (event: 'close' | 'error', listener: (error?: unknown) => void) => void
  // False once node-pty's _close() retired the master; Windows never emits 'close' for that.
  _writable?: boolean
}

export type SpawnedDaemonPty = {
  process: pty.IPty
  physicalOwner?: DaemonPtyPhysicalOwner
  shellPath: string
  spawnCwd: string
  startupCommandDeliveredInShellArgs?: boolean
  /** False when a wrapper owns the reported status, so no exit code may be read from it. */
  reportsChildExitStatus: boolean
  /** Windows: output seen while confirming ConPTY reads input; claim before subscribing. */
  claimStartupEvents?: () => ConptyStartupEvents
}

type SpawnedNativePty = {
  proc: pty.IPty
  physicalOwner: DaemonPtyPhysicalOwner
  claimStartupEvents?: () => ConptyStartupEvents
}

export async function spawnNativeDaemonPty(args: {
  creationWork?: TerminalCreationWork
  shellPath: string
  shellArgs: string[]
  spawnCwd: string
  env: Record<string, string>
  cols: number
  rows: number
  cell?: PtyCellSize
  windowsFallbackAttempts: WindowsShellSpawnAttempt[]
  /** The primary shell's argv is Orca's interactive default, so a respawn cannot repeat a command. */
  primaryArgsRespawnSafe?: boolean
  signal?: AbortSignal
  assertCreateAllowed?: () => void
  onMacosTccSpawnStrategy?: (strategy: 'wrapped' | 'direct') => void
  storageAdmissionDecision?: StorageAdmissionDecision
  storageAdmissionPlan?: StorageAdmissionPlan
}): Promise<SpawnedDaemonPty> {
  const assertStorageAdmission = (actualCwd: string): void => {
    const decision = args.storageAdmissionDecision
    if (!decision) {
      return
    }
    if (decision.status === 'denied') {
      throw new StorageAdmissionError(decision)
    }
    if (decision.status !== 'admitted') {
      return
    }
    if (args.storageAdmissionPlan) {
      assertStorageAdmissionDecisionValidForSpawn(
        decision,
        args.storageAdmissionPlan,
        args.signal,
        performance.now(),
        actualCwd
      )
      return
    }
    if (actualCwd !== decision.canonicalCwd) {
      throw new StorageAdmissionError(
        createDeniedDecision(
          { launchClass: decision.launchClass, route: decision.route, agent: decision.agent },
          'invalid_root_path',
          'Spawn cwd does not match admitted canonical cwd'
        )
      )
    }
  }
  let reportsChildExitStatus = true
  let unpublishedOwner: DaemonPtyPhysicalOwner | undefined
  const spawnOnce = async (
    shellPath: string,
    shellArgs: string[],
    cwd: string,
    env: Record<string, string>
  ): Promise<{ proc: pty.IPty; physicalOwner: DaemonPtyPhysicalOwner }> => {
    args.signal?.throwIfAborted()
    args.assertCreateAllowed?.()
    assertStorageAdmission(cwd)
    assertWslDistroAllowed(shellPath, shellArgs)
    const tcc = wrapShellSpawnForMacosTccAttribution(shellPath, shellArgs, env)
    // Establish the host job before any host launch so Windows hosts inherit kill-on-close membership.
    if (process.platform === 'win32') {
      assignHostProcessToKillOnCloseJob()
    }
    // Connect/launch the terminal host before wrapping so Linux terminal scopes bind to its slice.
    const preparedRustHost = await prepareUnifiedPtyHost(args.signal)
    const wrapped = wrapPtySpawnInTerminalScope(tcc.file, tcc.args, env)
    args.signal?.throwIfAborted()
    args.assertCreateAllowed?.()
    assertStorageAdmission(cwd)
    const attempt = Promise.withResolvers<PtyCreationDisposition>()
    args.creationWork?.join(attempt.promise)
    let proc: pty.IPty
    try {
      proc = await spawnUnifiedPty(wrapped.file, wrapped.args, {
        name: env.TERM ?? 'xterm-256color',
        cols: args.cols,
        rows: args.rows,
        cell: args.cell,
        cwd,
        env: wrapped.env,
        preparedRustHost,
        ...(args.signal ? { signal: args.signal } : {})
      })
      // Linux-only, and an older process-host left by a partial update lacks it (#51055).
      if (process.platform === 'linux') {
        dropInheritedNiceBoost(proc.pid)
      }
    } catch (error) {
      const retirement = takePtySpawnRetirement(error)
      attempt.resolve({ kind: 'failed', completion: retirement ?? Promise.resolve() })
      throw error
    }
    const physical = createDaemonPtyPhysicalOwner(proc, shellPath)
    unpublishedOwner = physical
    attempt.resolve({
      kind: 'physical',
      completion: physical.completion,
      exitCode: physical.exitCode,
      recover: physical.recover
    })
    physical.observeExit()
    if (args.signal?.aborted) {
      await physical.recover()
      args.signal.throwIfAborted()
    }
    reportsChildExitStatus = hostReportsChildExitStatus(tcc.file)
    try {
      args.onMacosTccSpawnStrategy?.(tcc.file === shellPath ? 'direct' : 'wrapped')
    } catch {
      /* Diagnostics cannot revoke an owned child. */
    }
    return { proc, physicalOwner: physical }
  }
  const spawnAt = async (
    shellPath: string,
    shellArgs: string[],
    cwd: string,
    env: Record<string, string>,
    respawnSafe: boolean
  ): Promise<SpawnedNativePty> => {
    if (process.platform !== 'win32') {
      return await spawnOnce(shellPath, shellArgs, cwd, env)
    }
    return spawnConptyWithInputReader(() => spawnOnce(shellPath, shellArgs, cwd, env), {
      label: shellPath,
      respawnSafe,
      ...(args.signal ? { signal: args.signal } : {})
    })
  }

  try {
    const spawned = await spawnAt(
      args.shellPath,
      args.shellArgs,
      args.spawnCwd,
      windowsAttemptEnv(args.env, args.windowsFallbackAttempts[0]),
      args.primaryArgsRespawnSafe === true
    )
    return {
      process: spawned.proc,
      physicalOwner: spawned.physicalOwner,
      shellPath: args.shellPath,
      spawnCwd: args.spawnCwd,
      reportsChildExitStatus,
      ...(spawned.claimStartupEvents ? { claimStartupEvents: spawned.claimStartupEvents } : {})
    }
  } catch (primaryErr) {
    // A returned predecessor stays owned until exit, including failed observer/startup setup.
    await unpublishedOwner?.recover()
    args.signal?.throwIfAborted()
    if (isStorageAdmissionDenialError(primaryErr)) {
      throw primaryErr
    }
    if (process.platform !== 'win32') {
      throw primaryErr
    }
    for (const attempt of args.windowsFallbackAttempts.slice(1)) {
      const attemptCwd =
        args.storageAdmissionDecision?.status === 'admitted'
          ? args.storageAdmissionDecision.canonicalCwd
          : attempt.effectiveCwd
      try {
        const spawned = await spawnAt(
          attempt.shellPath,
          attempt.shellArgs,
          attemptCwd,
          windowsAttemptEnv(args.env, attempt),
          args.primaryArgsRespawnSafe === true && !attempt.startupCommandDeliveredInShellArgs
        )
        const message = errorMessage(primaryErr)
        console.warn(
          `[daemon/pty] Primary shell "${args.shellPath}" failed (${message}), fell back to "${attempt.shellPath}"`
        )
        return {
          process: spawned.proc,
          physicalOwner: spawned.physicalOwner,
          shellPath: attempt.shellPath,
          spawnCwd: attemptCwd,
          startupCommandDeliveredInShellArgs: attempt.startupCommandDeliveredInShellArgs,
          reportsChildExitStatus,
          ...(spawned.claimStartupEvents ? { claimStartupEvents: spawned.claimStartupEvents } : {})
        }
      } catch (fallbackErr) {
        await unpublishedOwner?.recover()
        args.signal?.throwIfAborted()
        if (isStorageAdmissionDenialError(fallbackErr)) {
          throw fallbackErr
        }
      }
    }
    throw primaryErr
  }
}
