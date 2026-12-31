import type { ClaudeSession } from '../structured/claude-structured-session-state'

/**
 * A kept agent's background tasks started before this app did, so their starts aren't replayed:
 * each still-open one is restated as live (the journal already has its row, so none is written).
 */
const withLaunch = (toolUseId: string | undefined) => (toolUseId ? { tool_use_id: toolUseId } : {})

export function restateKeptClaudeBackgroundTasks(
  session: Pick<ClaudeSession, 'childWork' | 'backgroundTasks'> &
    Partial<Pick<ClaudeSession, 'translator'>>,
  taskIds: readonly string[],
  /** The last app left a turn running; with none, every open task is background work. */
  turnRunning: boolean,
  /** Saved subagents' launching calls, by task id. */
  launches: ReadonlyMap<string, string> = new Map(),
  /** Saved background commands the daemon saw end, by task id. */
  endedCommands: ReadonlySet<string> = new Set()
): void {
  const invocations = session.childWork.taskInvocations
  const starts = taskIds.map((task_id) => ({
    type: 'system',
    subtype: 'task_started',
    task_id,
    // A subagent's kind and launching call are only in its unreplayed start; without them the task
    // reads as unknown work and a follow-up can't send it to the background.
    ...(invocations.savedAsSubagent(task_id) ? { task_type: 'local_agent' } : {}),
    // Its ending may be lost; then a replayed background list without it is all that settles it.
    // A running turn's list also leaves out its foreground work, so that proves nothing.
    ...(endedCommands.has(task_id) && !turnRunning
      ? { task_type: 'local_bash', start_listed: true }
      : {}),
    ...withLaunch(launches.get(task_id) ?? invocations.savedLaunch(task_id)),
    // With no saved row, the replay may still bring its start, and the turn that made it.
    ...(invocations.savedAsBackground(task_id) || invocations.savedAsSubagent(task_id)
      ? {}
      : { start_unsaved: true }),
    // Foreground work ends with its turn; mid-turn, only the journal knows which ran in the background.
    is_backgrounded: !turnRunning || invocations.savedAsBackground(task_id),
    status: 'running'
  }))
  for (const start of starts) {
    session.childWork.observe(start, session.translator?.childToolOwner)
  }
  // One roster rebuild for all of them, not one per task.
  session.backgroundTasks.restate(starts)
}
