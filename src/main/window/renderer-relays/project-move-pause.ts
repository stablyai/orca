import type { FanoutEventSource } from '../../runtime/events/event-listener-fanout'
import { randomUUID } from 'node:crypto'
import type {
  WorkspaceSleepOutcome,
  WorkspaceSleepRequest
} from '#shared/workspace/lifecycle/workspace-sleep'
import { errorMessage } from '#shared/errors/error-message'
import {
  openProjectMovePauseChannel,
  type ProjectMovePauseChannel,
  type ProjectMovePauseWindow
} from './project-move-pause-window'

type SleepsWorkspaces = {
  sleepWorkspaces: (request: WorkspaceSleepRequest) => Promise<WorkspaceSleepOutcome[]>
}

type WindowPause = ProjectMovePauseWindow & {
  ids: string[]
  /** Of `ids`, the ones this window owns: it resolves where they sleep; a tab window only follows. */
  ownedIds: Set<string>
  channel: ProjectMovePauseChannel
}

/** The windows drawing a workspace, its owner first; none when its owner is not open. */
export type ProjectMovePauseWindowsOf = (worktreeId: string) => readonly ProjectMovePauseWindow[]

// Every window is asked at once, so each is the limit for all of them together.
const PREPARE_TIMEOUT_MS = 20_000
const PERSIST_TIMEOUT_MS = 120_000

/** Known stop receipts survive a renderer failure so the mover can journal partial progress. */
export class ProjectMovePauseError extends Error {
  constructor(
    cause: unknown,
    readonly outcomes: readonly WorkspaceSleepOutcome[],
    /** The window that could not pause its part, unless it is the main one or gone. */
    readonly windowTitle?: string
  ) {
    super(errorMessage(cause), { cause })
    this.name = 'ProjectMovePauseError'
  }
}

/**
 * Caller holds the move fence; verify every stop outcome before export and journal partial outcomes on rejection.
 * Main stops; each window drawing a workspace gets its sleep notices, and confirms their persistence.
 */
export async function pauseWorkspacesForProjectMove(
  replies: FanoutEventSource,
  windowsOf: ProjectMovePauseWindowsOf,
  workspaces: SleepsWorkspaces,
  worktreeIds: readonly string[]
): Promise<WorkspaceSleepOutcome[]> {
  const ids = [...new Set(worktreeIds)]
  if (ids.length === 0) {
    return []
  }
  const requestId = randomUUID()
  const drawnBy = new Map(ids.map((id) => [id, windowsOf(id)]))
  const pauses = pausesByWindow(replies, drawnBy, requestId)
  let outcomes: WorkspaceSleepOutcome[] = []
  // A window that reloaded, or got a workspace or tab since, never paused or saved it.
  const assertSameWindows = (): void => {
    if (pauses.some(({ channel }) => channel.isGone())) {
      throw new Error('project_move_pause_renderer_unavailable')
    }
    for (const [id, windows] of drawnBy) {
      const now = windowsOf(id)
      if (
        now.length !== windows.length ||
        now.some(({ window }, index) => window !== windows[index].window)
      ) {
        throw new Error('project_move_pause_windows_changed')
      }
    }
  }
  try {
    const targets = await inEachWindow(pauses, async ({ ids: drawn, ownedIds, channel }) => {
      const prepared = await channel.ask('prepare', { worktreeIds: drawn }, PREPARE_TIMEOUT_MS)
      if (!namesExactly(prepared.targets, drawn)) {
        throw new Error('project_move_pause_invalid_scope')
      }
      return prepared.targets.filter((target) => ownedIds.has(target.worktreeId))
    })
    assertSameWindows()
    outcomes = await workspaces.sleepWorkspaces({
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
    assertSameWindows()
    await inEachWindow(pauses, ({ ids: drawn, channel }) =>
      channel.ask(
        'persist',
        { successfulWorktreeIds: drawn.filter((id) => slept.has(id)) },
        PERSIST_TIMEOUT_MS
      )
    )
    assertSameWindows()
    return outcomes
  } catch (error) {
    throw error instanceof WindowPauseFailure
      ? new ProjectMovePauseError(error.cause, outcomes, error.windowTitle)
      : new ProjectMovePauseError(error, outcomes)
  } finally {
    for (const { channel } of pauses) {
      channel.release()
    }
  }
}

class WindowPauseFailure extends Error {
  constructor(
    cause: unknown,
    readonly windowTitle?: string
  ) {
    super(errorMessage(cause), { cause })
  }
}

function inEachWindow<T>(
  pauses: readonly WindowPause[],
  step: (pause: WindowPause) => Promise<T>
): Promise<T[]> {
  return Promise.all(
    pauses.map((pause) =>
      step(pause).catch((error: unknown) => {
        // A window that closed or reloaded is not there to be closed; trying again is enough.
        throw new WindowPauseFailure(error, pause.channel.isGone() ? undefined : pause.title)
      })
    )
  )
}

function pausesByWindow(
  replies: FanoutEventSource,
  drawnBy: ReadonlyMap<string, readonly ProjectMovePauseWindow[]>,
  requestId: string
): WindowPause[] {
  const pauses = new Map<ProjectMovePauseWindow['window'], WindowPause>()
  if ([...drawnBy.values()].some((windows) => windows.length === 0)) {
    throw new Error('renderer_unavailable')
  }
  for (const [id, windows] of drawnBy) {
    for (const [index, drawing] of windows.entries()) {
      const pause = pauses.get(drawing.window) ?? {
        ...drawing,
        ids: [],
        ownedIds: new Set<string>(),
        channel: openProjectMovePauseChannel(replies, drawing, requestId)
      }
      pauses.set(drawing.window, pause)
      pause.ids.push(id)
      if (index === 0) {
        pause.ownedIds.add(id)
      }
    }
  }
  return [...pauses.values()]
}

function namesExactly(rows: readonly { worktreeId: string }[], ids: readonly string[]): boolean {
  const named = new Set(rows.map((row) => row.worktreeId))
  return rows.length === ids.length && named.size === ids.length && ids.every((id) => named.has(id))
}
