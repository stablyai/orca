import { recordOpenCodeTerminalProfile } from '../../pty/opencode-terminal-profile'
import { ptyForegroundGroupReader } from '../../pty/process-retirement/pty-master-foreground-observation'
import { createGitBashConsoleCapacityDetector } from '../../../shared/terminal/pty/lifecycle/git-bash-console-capacity'
import { withInitialOutputDiagnostic } from '../../../shared/terminal/pty/lifecycle/terminal-start-failure'

import type * as pty from 'node-pty'
import { ManagedShellLifecycle, SHELL_LIFECYCLE_BINDING_ENV } from '../../managed-shell-lifecycle'
import {
  SHELL_LIFECYCLE_STATE_ENV,
  claimShellLifecycleStateFile,
  releaseShellLifecycleStateFile
} from '../../managed-shell-lifecycle-state-file'
import { isBracketedPasteSafeShell } from '../../../shared/shell/launch/startup-command-submission'
import {
  discardStagedStartupCommand,
  stageStartupCommand,
  startupStagingFailureNotice,
  type StartupCommandStaging
} from '../../../shared/shell/launch/startup-command-staging'
import { PtyStartupIngress } from '../../../shared/terminal/pty/ingress/pty-startup-ingress'
import { agentSuppressesOscColorQueryReplies } from '../../../shared/agent-launch/catalog/tui-agent-config'
import type { PtyIngressEmission } from '../../../shared/terminal/pty/ingress/pty-startup-ingress-contract'
import { resolvePtyOwnerBackend } from '../../../shared/terminal/pty/lifecycle/pty-owner-backend'
import {
  HOST_LOST_EXIT_CAUSE,
  type TerminalExitCause,
  resolveProcessExitCause
} from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { POSIX_SHELL_STARTUP_COMMAND_ENV } from '../../pty/shell-startup/posix-shell-startup-command'
import { getAgentForegroundContextPaths } from '../foreground/context-paths'
import { getSpawnedShellName } from './local-pty-launch-context'
import type { LocalPtyLaunchPlan } from './local-pty-launch-plan'
import { windowsAttemptStartupCommand } from '../shell-launch/windows/shell-fallback-chain'
import type { LocalPtyProviderOptions } from './local-pty-provider-types'
import {
  clearPtyState,
  dataListeners,
  ensurePtyEnding,
  exitListeners,
  getLoadGeneration,
  ptyAgentForegroundContextPaths,
  ptyAgentSessionIds,
  ptyIncarnations,
  ptyShellLifecycles,
  ptyInitialCwd,
  ptyLoadGeneration,
  ptyPhysicalExits,
  ptyProcesses,
  ptyReplacedByRestartIncarnations,
  ptyReportsChildExitStatus,
  ptyShellPath,
  ptyTerminalHandle,
  ptyWorktreeId,
  ptyWslDistroById,
  ptyWslGuestRootById,
  startupIngressByPty
} from './local-pty-provider-state'
import { createWslGuestRootObserver } from '../../../shared/shell/wsl/wsl-guest-root-marker'
import { createLocalPtyShellReadinessSession } from './local-pty-shell-readiness-session'
import { destroyPtyProcess, createPtyPhysicalExit } from './local-pty-termination'
import { writeStartupCommandWhenShellReady } from './local-pty-shell-ready-startup-command'
import type { PtySpawnOptions } from '../pty/provider-contract'
import type { PtySpawnResult } from '../pty/spawn-result'

export function activateLocalPtySession(args: {
  id: string
  incarnationId: string
  spawn: PtySpawnOptions
  getOptions: () => LocalPtyProviderOptions
  plan: LocalPtyLaunchPlan
  env: Record<string, string>
  proc: pty.IPty
  reportsChildExitStatus: boolean
  spawnedWslDistro: string | null | undefined
}): PtySpawnResult {
  const { id, incarnationId, spawn, getOptions, plan, env, proc, spawnedWslDistro } = args
  createPtyPhysicalExit(id)
  const ending = ensurePtyEnding(id)
  ptyReportsChildExitStatus.set(id, args.reportsChildExitStatus)
  recordOpenCodeTerminalProfile(proc, env)
  ptyProcesses.set(id, proc)
  ptyInitialCwd.set(id, plan.cwd)
  if (spawnedWslDistro !== undefined) {
    ptyWslDistroById.set(id, spawnedWslDistro)
  }
  // launchAgent survives command rewrites; recognition also catches typed agent commands.
  if (spawn.launchAgent || plan.startupAgentRecognition) {
    ptyAgentSessionIds.add(id)
  }
  ptyShellPath.set(id, plan.shellPath)
  if (env.ORCA_TERMINAL_HANDLE) {
    ptyTerminalHandle.set(id, env.ORCA_TERMINAL_HANDLE)
  }
  if (spawn.worktreeId) {
    ptyWorktreeId.set(id, spawn.worktreeId)
  }
  ptyAgentForegroundContextPaths.set(
    id,
    getAgentForegroundContextPaths({ cwd: spawn.cwd, worktreeId: spawn.worktreeId })
  )
  ptyLoadGeneration.set(id, getLoadGeneration())
  ptyIncarnations.set(id, incarnationId)
  const shellLifecycleStatePath = env[SHELL_LIFECYCLE_STATE_ENV]
  if (shellLifecycleStatePath) {
    void ptyPhysicalExits
      .get(id)
      ?.exitedPromise.then(() => releaseShellLifecycleStateFile(shellLifecycleStatePath))
  }
  const shellLifecycle = new ManagedShellLifecycle(
    env[SHELL_LIFECYCLE_BINDING_ENV],
    shellLifecycleStatePath
  )
  ptyShellLifecycles.set(id, shellLifecycle)
  getOptions().onSpawned?.(id, incarnationId)

  const emitIngressData = (emission: PtyIngressEmission): void => {
    const sequenceChars = emission.rawEndSeq - emission.rawStartSeq
    const { onData } = getOptions()
    if (emission.transformed || sequenceChars !== emission.data.length) {
      onData?.(id, emission.data, Date.now(), sequenceChars, true)
    } else {
      onData?.(id, emission.data, Date.now())
    }
    const runtimeFed = onData ? true : undefined
    for (const cb of dataListeners) {
      cb(
        emission.transformed || sequenceChars !== emission.data.length
          ? {
              id,
              data: emission.data,
              sequenceChars,
              seq: emission.rawEndSeq,
              transformed: true,
              runtimeFed
            }
          : { id, data: emission.data, runtimeFed }
      )
    }
  }
  const ownerBackend = resolvePtyOwnerBackend({
    platform: process.platform,
    shellPath: plan.shellPath,
    wslDistro: spawnedWslDistro
  })
  const initialOutput =
    ownerBackend === 'windows-conpty' ? createGitBashConsoleCapacityDetector(4096) : null
  const fencedProc: pty.IPty & {
    fencedWrite?: (expectedFgPgid: number, data: string) => void
  } = proc
  const startupIngress = new PtyStartupIngress({
    ...(spawn.startupIngress ? { intent: spawn.startupIngress } : {}),
    suppressColorQueryReplies: agentSuppressesOscColorQueryReplies(spawn.launchAgent),
    ownerBackend,
    readForegroundGroup: ptyForegroundGroupReader(proc),
    write: (data) => proc.write(data),
    ...(typeof fencedProc.fencedWrite === 'function'
      ? { fencedWrite: (fgPgid: number, data: string) => fencedProc.fencedWrite?.(fgPgid, data) }
      : {}),
    onEmission: emitIngressData
  })
  startupIngressByPty.set(id, startupIngress)
  if (spawn.startupNotice && spawn.command) {
    startupIngress.accept(spawn.startupNotice)
  }

  const readiness = createLocalPtyShellReadinessSession({
    id,
    spawn,
    plan,
    env,
    proc,
    startupIngress
  })
  const disposables: { dispose: () => void }[] = []
  const observeGuestRoot = spawnedWslDistro
    ? createWslGuestRootObserver((root) => ptyWslGuestRootById.set(id, root))
    : undefined
  const onDataDisposable = proc.onData((rawData) => {
    const data = shellLifecycle.accept(rawData)
    initialOutput?.observe(data)
    observeGuestRoot?.(data)
    readiness.acceptData(data)
  })
  if (onDataDisposable) {
    disposables.push(onDataDisposable)
  }
  ending.disposables = disposables

  let exitedBeforeSpawnReply = false
  let exitCause: TerminalExitCause | undefined
  let staging: StartupCommandStaging | undefined
  const onExitDisposable = proc.onExit(({ exitCode, signal }) => {
    exitedBeforeSpawnReply = true
    void releaseShellLifecycleStateFile(shellLifecycleStatePath)
    discardStagedStartupCommand(staging)
    // node-pty may pair exitCode 0 with a fatal signal; classify while signal and spawn provenance are available.
    let cause = resolveProcessExitCause({
      exitCode,
      signal,
      hostReportsChildExitStatus: ptyReportsChildExitStatus.get(id)
    })
    const wasTerminationRequested = ending.terminationMode !== undefined
    const wasCloseAskedFor = wasTerminationRequested && !ending.isOrphanSweep
    const replacedByRestart = ptyReplacedByRestartIncarnations.get(id) === incarnationId
    if (replacedByRestart) {
      ptyReplacedByRestartIncarnations.delete(id)
    }
    ptyPhysicalExits.get(id)?.markExited()
    // Why: neutralize proc.kill before destroy — node-pty SIGHUPs on socket 'close', which can race here and signal a reaped/recycled pid.
    if (process.platform !== 'win32') {
      ;(proc as unknown as { kill: (sig?: string) => void }).kill = () => {}
    }
    readiness.prepareForExit()
    clearPtyState(id)
    startupIngress.drainAndClose()
    cause = replacedByRestart
      ? HOST_LOST_EXIT_CAUSE
      : withInitialOutputDiagnostic(
          wasCloseAskedFor ? { kind: 'operator_close' } : cause,
          initialOutput?.detected() === true
        )
    exitCause = cause
    startupIngressByPty.delete(id)
    // Release the natural-exit ptmx fd now instead of waiting for GC.
    destroyPtyProcess(proc, { alreadyKilled: wasTerminationRequested })
    ptyReportsChildExitStatus.delete(id)
    const { onExit } = getOptions()
    // When replaced by restart, let bind-listeners mark intentionalPtyStops('replaced') before runtime.onPtyExit runs.
    if (!replacedByRestart) {
      onExit?.(id, exitCode, incarnationId, cause)
    }
    for (const cb of exitListeners) {
      cb({
        id,
        code: exitCode,
        incarnationId,
        cause,
        runtimeFed: !replacedByRestart && onExit ? true : undefined,
        ...(replacedByRestart ? { replacedByRestart: true as const } : {})
      })
    }
  })
  if (onExitDisposable) {
    if (exitedBeforeSpawnReply) {
      onExitDisposable.dispose()
    } else {
      ending.exitDisposable = onExitDisposable
    }
  }

  const startupCommandDeliveredByWrapper =
    spawn.command !== undefined &&
    plan.shellReadyLaunch?.env[POSIX_SHELL_STARTUP_COMMAND_ENV] === spawn.command
  if (
    !exitedBeforeSpawnReply &&
    spawn.command &&
    !plan.startupCommandDeliveredInShellArgs &&
    !startupCommandDeliveredByWrapper
  ) {
    // Why: shells with bracketed paste armed take a multiline startup prompt literally; others use raw submit.
    const spawnedShellName = getSpawnedShellName(plan.shellPath).toLowerCase()
    const bracketedPasteSafe =
      process.platform !== 'win32' &&
      isBracketedPasteSafeShell({
        shellName: spawnedShellName,
        waitsForShellReady: plan.shellReadyLaunch?.supportsReadyMarker === true
      })
    staging = stageStartupCommand({
      command:
        windowsAttemptStartupCommand(plan.windowsFallbackAttempts, plan.shellPath) ?? spawn.command,
      shellPath: plan.shellPath,
      orcaBuiltLine: spawn.launchAgent !== undefined,
      userWroteCommand: spawn.userWroteCommand
    })
    const notice = startupStagingFailureNotice(staging)
    if (notice) {
      startupIngress.accept(notice)
      console.warn(`[pty] Could not stage startup command for ${id}; typing it in full`, {
        reason: staging.failure
      })
    }
    writeStartupCommandWhenShellReady(
      readiness.shellReadyPromise,
      {
        onData: proc.onData.bind(proc),
        write: (data) => {
          shellLifecycle.invalidateInput()
          proc.write(data)
        }
      },
      staging.command,
      (cleanup) => {
        readiness.setStartupCommandCleanup(cleanup)
      },
      {
        bracketedPasteSafe,
        onWrite: readiness.noteStartupCommandTyped
      }
    )
  }

  // Memory collection needs a proven positive OS PID; node-pty can briefly publish zero during spawn.
  const rawPid = proc.pid
  const pid = typeof rawPid === 'number' && Number.isFinite(rawPid) && rawPid > 0 ? rawPid : null
  claimShellLifecycleStateFile(shellLifecycleStatePath)
  return {
    id,
    incarnationId,
    pid,
    startupCwdSource: 'request',
    ...(exitedBeforeSpawnReply ? { exitedBeforeSpawnReply: true, exitCause } : {}),
    ...(spawnedWslDistro !== undefined ? { wslDistro: spawnedWslDistro } : {})
  }
}
