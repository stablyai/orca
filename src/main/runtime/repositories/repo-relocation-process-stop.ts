import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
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
  stopTerminalsForWorktree: (
    ...args: StopTerminalsForWorktreeArgs
  ) => StopTerminalsForWorktreeResult
}

/** Stops live PTYs and structured agent processes for relocated worktrees without retiring chat tabs. */
export async function stopProjectProcessesForRelocation(
  deps: RepoRelocationProcessStopDeps,
  repo: Repo,
  oldWorktreeIds: readonly string[]
): Promise<void> {
  const uniqueWorktreeIds = [...new Set(oldWorktreeIds)]
  if (uniqueWorktreeIds.length === 0) {
    return
  }

  const deadline = Date.now() + RELOCATION_PROCESS_STOP_BUDGET_MS
  const parsedHost = parseExecutionHostId(getRepoExecutionHostId(repo))
  const baseStopOptions: WorktreeTerminalStopOptions = {
    list: 'every',
    deadline,
    requestStopsPastDeadline: true,
    ...(parsedHost?.kind === 'runtime'
      ? { resolvedRuntimeEnvironmentId: parsedHost.environmentId }
      : { resolvedConnectionId: parsedHost?.kind === 'ssh' ? parsedHost.targetId : null })
  }
  const sessionHost = getStructuredAgentSessionHost()

  for (const worktreeId of uniqueWorktreeIds) {
    try {
      await deps.stopTerminalsForWorktree(worktreeId, {
        ...baseStopOptions,
        resolvedWorktreeId: worktreeId
      })
    } catch (error) {
      console.warn('[repo.relocate] failed to stop worktree terminals before relocate:', error)
    }

    if (sessionHost) {
      try {
        await raceDeadline(Promise.resolve(sessionHost.sleepWorkspace(worktreeId, false)), deadline)
      } catch (error) {
        console.warn(
          '[repo.relocate] failed to pause structured agent session before relocate:',
          error
        )
      }
    }
  }
}
