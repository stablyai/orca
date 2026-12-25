import { spawn, type ChildProcess } from 'node:child_process'
import { spawnNativeProcess } from '@orca/process-host/native-process-spawn'
import { createPosixGroupTermination } from '@orca/process-host/posix-group-termination'
import { classifyGitCommand } from '../../../shared/git/commands/git-command-classification'
import { boundChildOutputAfterExit } from '../../../shared/process-streams/bounded-child-output-drain'
import { recordSubprocessSpawn } from '../../diagnostics/main-thread-churn-probe'
import type { ResolvedCommand } from './host-routing/wsl-command-resolution'
import {
  applyGitEnvRecipe,
  baseGitProcessEnv,
  type GitEnvRecipe
} from './git-environment/git-process-env'
import type { GitSpawnOptions } from './git-spawn'
import {
  endAbandonedWorkerChild,
  killSpawnedCommandTree
} from './process-capture/spawned-command-tree-kill'
import {
  canSpawnOnWorkerThread,
  isAbandonedWorkerChildError,
  isWorkerChildStdinWriteError,
  spawnProcessOnWorkerThread,
  spawnWorkerReadyNow,
  type WorkerThreadChildProcess
} from '../../worker-thread-child-process/worker-thread-child-process'

export type SpawnedGitStreamChild = {
  child: ChildProcess | WorkerThreadChildProcess
  ownedGroupChild: ChildProcess | null
  ownedWorkerGroupChild: WorkerThreadChildProcess | null
}

export type GitStreamSpawnOptions = GitSpawnOptions & {
  gitEnvRecipe?: GitEnvRecipe
}

function resolveMainStreamEnv(spawnOptions: GitStreamSpawnOptions): NodeJS.ProcessEnv {
  if (spawnOptions.env !== undefined) {
    return spawnOptions.env
  }
  return spawnOptions.gitEnvRecipe
    ? applyGitEnvRecipe(spawnOptions.gitEnvRecipe)
    : baseGitProcessEnv()
}

/** Starts a streamed Git child; ownedGroupChild / ownedWorkerGroupChild is set when it leads its own POSIX group. */
export function spawnGitStreamChild(
  command: ResolvedCommand,
  args: string[],
  spawnOptions: GitStreamSpawnOptions
): SpawnedGitStreamChild {
  if (process.platform !== 'win32' && !command.wsl) {
    if (spawnWorkerReadyNow()) {
      const spawnStartedAt = performance.now()
      const child = spawnProcessOnWorkerThread({
        program: command.binary,
        args: command.args,
        cwd: command.cwd,
        ...(spawnOptions.env !== undefined
          ? { env: spawnOptions.env }
          : spawnOptions.gitEnvRecipe
            ? { gitEnvRecipe: spawnOptions.gitEnvRecipe }
            : { gitEnvRecipe: { untranslatedOutput: true } }),
        terminationBarrier: true
      })
      child.stdin.end()
      recordSubprocessSpawn(command.binary, command.args, performance.now() - spawnStartedAt)
      return { child, ownedGroupChild: null, ownedWorkerGroupChild: child }
    }
    const child = spawnNativeProcess(
      command.binary,
      command.args,
      {
        cwd: command.cwd,
        env: resolveMainStreamEnv(spawnOptions),
        stdio: spawnOptions.stdio,
        windowsHide: true,
        detached: true
      },
      undefined,
      recordSubprocessSpawn
    )
    return { child, ownedGroupChild: child, ownedWorkerGroupChild: null }
  }
  const spawnStartedAt = performance.now()
  const boundOutputAfterExit = process.platform === 'win32' && classifyGitCommand(args) === 'read'
  if (process.platform === 'win32' && canSpawnOnWorkerThread()) {
    // Windows CreateProcessW can stall the calling loop for seconds under endpoint security (#11161, #27362).
    // The resolved command is the one main would start: native Git, WSL's direct Git, or wsl.exe.
    const child = spawnProcessOnWorkerThread({
      program: command.binary,
      args: command.args,
      cwd: command.cwd,
      ...(spawnOptions.env !== undefined
        ? { env: spawnOptions.env }
        : spawnOptions.gitEnvRecipe
          ? { gitEnvRecipe: spawnOptions.gitEnvRecipe }
          : { gitEnvRecipe: { untranslatedOutput: true } }),
      ...(boundOutputAfterExit ? { boundOutputAfterExit: true as const } : {})
    })
    child.stdin.end()
    recordSubprocessSpawn(command.binary, command.args, performance.now() - spawnStartedAt)
    return { child, ownedGroupChild: null, ownedWorkerGroupChild: null }
  }
  if (command.wslMode === 'direct-git') {
    const child = spawn(command.binary, command.args, {
      cwd: command.cwd,
      env: resolveMainStreamEnv(spawnOptions),
      stdio: spawnOptions.stdio,
      windowsHide: true
    })
    recordSubprocessSpawn(command.binary, command.args, performance.now() - spawnStartedAt)
    if (boundOutputAfterExit) {
      boundChildOutputAfterExit(child)
    }
    return { child, ownedGroupChild: null, ownedWorkerGroupChild: null }
  }
  const {
    gitEnvRecipe: _gitEnvRecipe,
    wslDistro: _wslDistro,
    admissionTier: _admissionTier,
    hostGit: _hostGit,
    ...nativeOptions
  } = spawnOptions
  const child = spawnNativeProcess(
    command.binary,
    command.args,
    {
      ...nativeOptions,
      env: baseGitProcessEnv(resolveMainStreamEnv(spawnOptions)),
      windowsHide: true,
      cwd: command.cwd
    },
    undefined,
    recordSubprocessSpawn
  )
  if (boundOutputAfterExit) {
    boundChildOutputAfterExit(child)
  }
  return {
    child,
    ownedGroupChild: null,
    ownedWorkerGroupChild: null
  }
}

/** Tracks POSIX group / worker termination for a streamed Git child so admission always releases. */
export function attachGitStreamChildTermination(
  spawned: SpawnedGitStreamChild,
  isStopping: () => boolean
): {
  terminated: Promise<void>
  stop: () => void
  shouldIgnoreError: (error: Error) => boolean
  shouldStopOnError: (error: Error) => boolean
} {
  const { child, ownedGroupChild, ownedWorkerGroupChild } = spawned
  let groupTermination: ReturnType<typeof createPosixGroupTermination> | undefined
  let terminationReported = false
  const terminated = new Promise<void>((resolveTermination) => {
    const reportTermination = (): void => {
      if (terminationReported) {
        return
      }
      terminationReported = true
      resolveTermination()
    }
    if (ownedGroupChild) {
      groupTermination = createPosixGroupTermination(ownedGroupChild, reportTermination)
      ownedGroupChild.once('close', groupTermination.close)
    } else if (ownedWorkerGroupChild) {
      ownedWorkerGroupChild.once('group-terminated', reportTermination)
      ownedWorkerGroupChild.once('group-stop-unverified', () => {
        if (ownedWorkerGroupChild.closed) {
          reportTermination()
        }
      })
      ownedWorkerGroupChild.once('close', () => {
        if (!isStopping() || ownedWorkerGroupChild.ownedGroupStopUnverified) {
          reportTermination()
        }
      })
    } else {
      child.once('close', reportTermination)
    }
    // Not once: an earlier child error must not hide a later worker abandonment.
    child.on('error', (error) => {
      if (ownedWorkerGroupChild && isWorkerChildStdinWriteError(error)) {
        return
      }
      if (!child.pid) {
        reportTermination()
      } else if (isAbandonedWorkerChildError(error)) {
        // A streamed read holds only admission, which a lost worker returns.
        endAbandonedWorkerChild(
          child,
          undefined,
          reportTermination,
          true,
          ownedWorkerGroupChild !== null
        )
      }
    })
  })
  return {
    terminated,
    stop: () => {
      if (groupTermination) {
        void groupTermination.stop()
      } else if (ownedWorkerGroupChild) {
        ownedWorkerGroupChild.stopOwnedGroup()
        ownedWorkerGroupChild.discardOutput()
      } else {
        void killSpawnedCommandTree(child)
      }
    },
    shouldIgnoreError: (error) =>
      ownedWorkerGroupChild !== null && isWorkerChildStdinWriteError(error),
    shouldStopOnError: (error) =>
      Boolean((groupTermination || ownedWorkerGroupChild) && child.pid) &&
      !isAbandonedWorkerChildError(error)
  }
}
