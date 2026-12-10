import { isPaneSleepRecord, type SleepingAgentSessionRecord } from '../agent-session-resume'

export type RestoredPaneAgentResumeSettings = {
  /** Relaunch the agent a restored terminal was running; absent means on. Off opens a plain shell and keeps the record; slept workspaces still wake their agents. */
  terminalResumeAgentsOnRestore?: boolean
}

/** Whether a restored pane relaunches its agent: a slept pane always wakes; anything else only while the setting is on. */
export function restoredPaneResumesAgent(
  record: Pick<SleepingAgentSessionRecord, 'origin'> | undefined,
  resumeAgentsOnRestore: boolean | undefined
): boolean {
  return resumeAgentsOnRestore !== false || (record !== undefined && isPaneSleepRecord(record))
}
