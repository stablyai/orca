import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import type { WorktreeTerminalMutationLock } from '../workspaces/lifecycle/worktree-terminal-mutation-lock'
import type { Repo } from '../../../shared/repository/repo-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type {
  StopTerminalsForWorktreeArgs,
  StopTerminalsForWorktreeResult
} from '../construction/runtime-host-service-calls'
import type { WorktreeTerminalStopOptions } from '../terminal/stop/worktree-terminal-stop-options'

const RELOCATION_PROCESS_STOP_BUDGET_MS = 10_000

async function raceDeadline<T>(value: Promise<T>, deadline: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      value,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()))
      })
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

export type RepoRelocationProcessStopDeps = {
  terminalMutationLock: WorktreeTerminalMutationLock
  stopTerminalsForWorktree: (
    ...args: StopTerminalsForWorktreeArgs
  ) => StopTerminalsForWorktreeResult
}

export async function withProjectProcessesStopped<T>(
  deps: RepoRelocationProcessStopDeps,
  repo: Repo,
  oldWorktreeIds: readonly string[],
  commit: () => T
): Promise<T> {
  const deadline = Date.now() + RELOCATION_PROCESS_STOP_BUDGET_MS
  const releases: (() => void)[] = []
  // Drain in-flight spawns before the first sweep and exclude new ones through the catalog write.
  const keys = [...new Set(oldWorktreeIds.map(worktreeIdentityKey))].sort()
  try {
    for (const key of keys) {
      releases.push(await deps.terminalMutationLock.acquire(key, 'exclusive', deadline))
    }
    await stopProjectProcessesForRelocation(deps, repo, oldWorktreeIds, deadline)
    return commit()
  } finally {
    for (const release of releases.toReversed()) {
      release()
    }
  }
}

async function stopProjectProcessesForRelocation(
  deps: RepoRelocationProcessStopDeps,
  repo: Repo,
  oldWorktreeIds: readonly string[],
  deadline: number
): Promise<void> {
  const parsedHost = parseExecutionHostId(getRepoExecutionHostId(repo))
  const baseStopOptions: WorktreeTerminalStopOptions = {
    list: 'every',
    deadline,
    keepHistory: true,
    ...(parsedHost?.kind === 'runtime'
      ? { resolvedRuntimeEnvironmentId: parsedHost.environmentId }
      : { resolvedConnectionId: parsedHost?.kind === 'ssh' ? parsedHost.targetId : null })
  }
  const sessionHost = getStructuredAgentSessionHost()

  for (const worktreeId of oldWorktreeIds) {
    const stopped = await raceDeadline(
      deps.stopTerminalsForWorktree(worktreeId, {
        ...baseStopOptions,
        resolvedWorktreeId: worktreeId
      }),
      deadline
    )
    if (!stopped) {
      throw new Error('Timed out stopping terminals before repository relocation')
    }
    if (sessionHost) {
      const paused = await raceDeadline(sessionHost.sleepWorkspace(worktreeId, false), deadline)
      if (!paused || paused.failures?.length) {
        throw new Error('Could not confirm agent pause before repository relocation')
      }
    }
  }
}
