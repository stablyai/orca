import type { SleepingAgentLaunchConfig } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { isPtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import { isRecord } from '#shared/validation/record'

/** The Orca launch running in a session, kept by the daemon so it outlives a main restart. */
export type DaemonLaunchNote = {
  launchToken: string
  launchConfig: SleepingAgentLaunchConfig
  /** Set only by a handover. Null when the old host couldn't identify a foreground job. */
  handoverPgid?: number | null
}

/** Main arms the launch it admits and retires it by token, so a stale retire cannot clear a newer launch. */
export type DaemonLaunchNoteChange =
  | { arm: DaemonLaunchNote }
  | { retire: string }
  | { retireUnknown: string }

export type SetLaunchNoteRequest = {
  id: string
  type: 'setLaunchNote'
  payload: { sessionId: string; change: DaemonLaunchNoteChange }
}

const isString = (value: unknown): value is string => typeof value === 'string'
const isStringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every(isString)

export function parseDaemonLaunchNoteChange(raw: unknown): DaemonLaunchNoteChange | null {
  if (!isRecord(raw)) {
    return null
  }
  const { arm, retire, retireUnknown } = raw
  if (isString(retire)) {
    return { retire }
  }
  if (isPtyIncarnationId(retireUnknown)) {
    return { retireUnknown }
  }
  const note = parseDaemonLaunchNote(arm)
  return note ? { arm: note } : null
}

function parseDaemonLaunchNote(raw: unknown): DaemonLaunchNote | null {
  if (!isRecord(raw)) {
    return null
  }
  const { launchToken, launchConfig: config } = raw
  if (!isString(launchToken) || launchToken.length === 0 || launchToken.length > 128) {
    return null
  }
  if (!isRecord(config)) {
    return null
  }
  const { agentArgs, agentEnv, agentCommand, ompResumeFilePath, forkParentSessionId } = config
  if (
    !isString(agentArgs) ||
    !isStringRecord(agentEnv) ||
    (agentCommand !== undefined && !isString(agentCommand)) ||
    (ompResumeFilePath !== undefined && !isString(ompResumeFilePath)) ||
    (forkParentSessionId !== undefined && !isString(forkParentSessionId))
  ) {
    return null
  }
  return {
    launchToken,
    launchConfig: {
      agentArgs,
      agentEnv: { ...agentEnv },
      ...(agentCommand ? { agentCommand } : {}),
      ...(ompResumeFilePath ? { ompResumeFilePath } : {}),
      ...(forkParentSessionId ? { forkParentSessionId } : {})
    }
  }
}
