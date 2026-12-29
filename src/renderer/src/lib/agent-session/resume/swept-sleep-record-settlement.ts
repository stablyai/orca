import { useAppStore } from '@/store/index'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import {
  activationTreatsNoteAsFinished,
  isWorkspaceSleepRecord
} from '../../../../../shared/workspace/lifecycle/workspace-sleep'
import { retireSleepRecordInMain } from './sleep-record-retirement'
import { isStructuredAgentSyntheticSleepingRecord } from './structured-agent-synthetic-sleeping-record'

// A stranded workspace sleep record is the only handle to an unfinished session, never passive history.
export function sweepTreatsAsFinished(record: SleepingAgentSessionRecord): boolean {
  return activationTreatsNoteAsFinished(record) && !isWorkspaceSleepRecord(record)
}

// Interrupted turns remain resumable at the prompt; discarding their records strands wake/restart recovery.
export function isInvalidWorktreeActivationRecord(record: SleepingAgentSessionRecord): boolean {
  if (isStructuredAgentSyntheticSleepingRecord(record)) {
    return true
  }
  if (!record.origin && record.state === 'done') {
    return true
  }
  return (
    record.state !== 'done' && record.capturedAt - record.updatedAt > AGENT_STATUS_STALE_AFTER_MS
  )
}

export function settleSweptRecord(record: SleepingAgentSessionRecord): void {
  useAppStore.getState().clearSleepingAgentSession(record.paneKey)
  retireSleepRecordInMain(record)
}
