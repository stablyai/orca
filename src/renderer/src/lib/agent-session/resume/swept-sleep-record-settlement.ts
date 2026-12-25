import { useAppStore } from '@/store/index'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  activationTreatsNoteAsFinished,
  isWorkspaceSleepRecord
} from '../../../../../shared/workspace/lifecycle/workspace-sleep'
import { retireSleepRecordInMain } from './sleep-record-retirement'

// A stranded workspace sleep record is the only handle to an unfinished session, never passive history.
export function sweepTreatsAsFinished(record: SleepingAgentSessionRecord): boolean {
  return activationTreatsNoteAsFinished(record) && !isWorkspaceSleepRecord(record)
}

export function settleSweptRecord(record: SleepingAgentSessionRecord): void {
  useAppStore.getState().clearSleepingAgentSession(record.paneKey)
  retireSleepRecordInMain(record)
}
