import type { ChildProcess } from 'node:child_process'
import { spawnNativeProcess } from '@orca/process-host/native-process-spawn'
import { recordSubprocessSpawn } from '../../../diagnostics/main-thread-churn-probe'
import type { ResolvedCommand } from '../../command-runner/host-routing/wsl-command-resolution'
import { nonInteractiveGitEnv } from '../../command-runner/git-environment/git-process-env'
import { killSpawnedCommandTree } from '../../command-runner/process-capture/spawned-command-tree-kill'
import {
  canSpawnOnWorkerThread,
  spawnProcessOnWorkerThread,
  type WorkerThreadChildProcess
} from '../../../worker-thread-child-process/worker-thread-child-process'

export type BatchChildProcess = ChildProcess | WorkerThreadChildProcess

export function spawnBatchChild(
  command: ResolvedCommand,
  env: NodeJS.ProcessEnv | undefined
): { child: BatchChildProcess; ownedPosixGroup: boolean } {
  const childEnv = nonInteractiveGitEnv(env)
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
): void {
  const pid = child.pid
  if (ownedPosixGroup && typeof pid === 'number' && pid > 0) {
    try {
      process.kill(-pid, 'SIGKILL')
      return
    } catch {
      // Already exited.
    }
  }
  if (syncOnly) {
    if (
      process.platform === 'win32' &&
      typeof pid === 'number' &&
      pid > 0 &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // Already exited or inaccessible.
      }
    }
    try {
      child.kill('SIGKILL')
    } catch {
      // Child handle may already be closed.
    }
    return
  }
  void killSpawnedCommandTree(child)
}
