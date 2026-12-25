import { useAppStore } from '@/store/index'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import {
  activationTreatsNoteAsFinished,
  isWorkspaceSleepRecord
} from '../../../../../shared/workspace/lifecycle/workspace-sleep'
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

// Main keeps workspace sleep records, so one this sweep settles must leave main's session too.
export function settleSweptRecord(record: SleepingAgentSessionRecord): void {
  useAppStore.getState().clearSleepingAgentSession(record.paneKey)
  if (!isWorkspaceSleepRecord(record)) {
    return
  }
  const { worktreeId, paneKey } = record
  void Promise.resolve()
    .then(() => window.api.worktrees.retireStrandedSleepRecord({ worktreeId, paneKey }))
    .catch((error: unknown) =>
      console.warn('[sleep-resume] could not retire a stranded sleep record', error)
    )
}
