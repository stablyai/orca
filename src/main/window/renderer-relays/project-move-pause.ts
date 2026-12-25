import { randomUUID } from 'node:crypto'
import type {
  WorkspaceSleepOutcome,
  WorkspaceSleepRequest
} from '../../../shared/workspace/lifecycle/workspace-sleep'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  openProjectMovePauseChannel,
  type ProjectMovePauseChannel,
  type ProjectMovePauseWindow
} from './project-move-pause-window'

type SleepRuntime = {
  sleepWorkspaces: (request: WorkspaceSleepRequest) => Promise<WorkspaceSleepOutcome[]>
}

type WindowPause = ProjectMovePauseWindow & { ids: string[]; channel: ProjectMovePauseChannel }

/** Known stop receipts survive a renderer failure so the mover can journal partial progress. */
export class ProjectMovePauseError extends Error {
  constructor(
    cause: unknown,
    readonly outcomes: readonly WorkspaceSleepOutcome[],
    /** The window that could not pause its part, unless it is the main one. */
    readonly windowTitle?: string
  ) {
    super(errorMessage(cause), { cause })
    this.name = 'ProjectMovePauseError'
  }
}

/**
 * Caller holds the move fence; verify every stop outcome before export and journal partial outcomes on rejection.
 * Main stops; each window, which gets the sleep notices of the workspaces it owns, confirms their persistence.
 */
export async function pauseWorkspacesForProjectMove(
  windowOf: (worktreeId: string) => ProjectMovePauseWindow | null,
  runtime: SleepRuntime,
  worktreeIds: readonly string[]
): Promise<WorkspaceSleepOutcome[]> {
  const ids = [...new Set(worktreeIds)]
  if (ids.length === 0) {
    return []
  }
  const requestId = randomUUID()
  const pauses = pausesByWindow(ids, windowOf, requestId)
  let outcomes: WorkspaceSleepOutcome[] = []
  let failedIn: string | undefined
  const inEachWindow = <T>(step: (pause: WindowPause) => Promise<T>): Promise<T[]> =>
    Promise.all(
      pauses.map((pause) =>
        step(pause).catch((error: unknown) => {
          failedIn ??= pause.title
          throw error
        })
      )
    )
  try {
    const targets = await inEachWindow(async (pause) => {
      const prepared = await pause.channel.ask('prepare', { worktreeIds: pause.ids }, 20_000)
      if (!namesExactly(prepared.targets, pause.ids)) {
        throw new Error('project_move_pause_invalid_scope')
      }
      return prepared.targets
    })
    outcomes = await runtime.sleepWorkspaces({
      targets: targets.flat(),
      markChatsAsleep: false,
      projectMovePauseId: requestId
    })
    if (!namesExactly(outcomes, ids)) {
      throw new Error('project_move_pause_invalid_outcomes')
    }
    const slept = new Set(
      outcomes.filter((outcome) => !outcome.failure).map((outcome) => outcome.worktreeId)
    )
    await inEachWindow((pause) =>
      pause.channel.ask(
        'persist',
        { successfulWorktreeIds: pause.ids.filter((id) => slept.has(id)) },
        120_000
      )
    )
    return outcomes
  } catch (error) {
    throw new ProjectMovePauseError(error, outcomes, failedIn)
  } finally {
    for (const { channel } of pauses) {
      channel.release()
    }
  }
}

function pausesByWindow(
  ids: readonly string[],
  windowOf: (worktreeId: string) => ProjectMovePauseWindow | null,
  requestId: string
): WindowPause[] {
  const owners = ids.map((id) => {
    const owner = windowOf(id)
    if (!owner) {
      throw new Error('renderer_unavailable')
    }
    return { id, owner }
  })
  return [...Map.groupBy(owners, ({ owner }) => owner.window).values()].map((owned) => ({
    ...owned[0].owner,
    ids: owned.map(({ id }) => id),
    channel: openProjectMovePauseChannel(owned[0].owner, requestId)
  }))
}

function namesExactly(rows: readonly { worktreeId: string }[], ids: readonly string[]): boolean {
  const named = new Set(rows.map((row) => row.worktreeId))
  return rows.length === ids.length && named.size === ids.length && ids.every((id) => named.has(id))
}
