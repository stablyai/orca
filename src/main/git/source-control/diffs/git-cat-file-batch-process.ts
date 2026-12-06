import type { ChildProcess } from 'node:child_process'
import { spawnNativeProcess } from '@orca/process-host/native-process-spawn'
import { recordSubprocessSpawn } from '../../../diagnostics/main-thread-churn-probe'
import type { ResolvedCommand } from '../../command-runner/host-routing/wsl-command-resolution'
import { nonInteractiveGitEnv } from '../../command-runner/git-environment/git-process-env'
import { killSpawnedCommandTree } from '../../command-runner/process-capture/spawned-command-tree-kill'
import {
  canSignalNumericPid,
  readBoundCreationTime
} from '../../command-runner/process-capture/windows-pid-signal-admission'
import {
  canSpawnOnWorkerThread,
  spawnProcessOnWorkerThread,
  WorkerThreadChildProcess
} from '../../../worker-thread-child-process/worker-thread-child-process'

export type BatchChildProcess = ChildProcess | WorkerThreadChildProcess

export function spawnBatchChild(
  command: ResolvedCommand,
  env: NodeJS.ProcessEnv | undefined
): { child: BatchChildProcess; ownedPosixGroup: boolean } {
  // Never trigger lazy promisor fetches inside a shared batch worker (prevents serialized hangs and untrusted uploadpack runs).
  const childEnv = { ...nonInteractiveGitEnv(env), GIT_NO_LAZY_FETCH: '1' }
  const spawnStartedAt = performance.now()
  if (process.platform !== 'win32' && !command.wsl) {
    const child = spawnNativeProcess(
      command.binary,
      command.args,
      {
        cwd: command.cwd,
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: true
      },
      undefined,
      recordSubprocessSpawn
    )
    return { child, ownedPosixGroup: true }
  }
  if (process.platform === 'win32' && canSpawnOnWorkerThread()) {
    const child = spawnProcessOnWorkerThread({
      program: command.binary,
      args: command.args,
      cwd: command.cwd,
      env: childEnv
    })
    recordSubprocessSpawn(command.binary, command.args, performance.now() - spawnStartedAt)
    return { child, ownedPosixGroup: false }
  }
  const child = spawnNativeProcess(
    command.binary,
    command.args,
    {
      cwd: command.cwd,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    },
    undefined,
    recordSubprocessSpawn
  )
  return { child, ownedPosixGroup: false }
}

export function forceKillBatchChild(
  child: BatchChildProcess,
  ownedPosixGroup: boolean,
  syncOnly: boolean
): Promise<void> {
  const pid = child.pid
  if (ownedPosixGroup && typeof pid === 'number' && pid > 0) {
    try {
      process.kill(-pid, 'SIGKILL')
      return Promise.resolve()
    } catch {
      // Already exited.
    }
  }
  if (syncOnly) {
    if (
      process.platform === 'win32' &&
      child instanceof WorkerThreadChildProcess &&
      typeof pid === 'number' &&
      pid > 0 &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      const creationTimeMs = readBoundCreationTime(child)
      // Only issue a numeric Windows PID kill when creation time is bound so a reused PID is never signalled.
      if (
        typeof creationTimeMs === 'number' &&
        canSignalNumericPid({ pid, creationTimeMs }, 'git-cat-file-batch-exit')
      ) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // Already exited or inaccessible.
        }
      }
    }
    try {
      child.kill('SIGKILL')
    } catch {
      // Child handle may already be closed.
    }
    return Promise.resolve()
  }
  return killSpawnedCommandTree(child)
}
