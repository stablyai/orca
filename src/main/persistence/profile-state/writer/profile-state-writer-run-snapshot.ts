import {
  automationRunsFromEntries,
  parseAutomationRunValue,
  type AutomationRunEntry
} from '../automation-runs/profile-state-automation-runs-payload'
import type { ParsedAutomationRunsReplacement } from '../automation-runs/profile-state-automation-runs-model'
import { ProfileStateWriterError } from './profile-state-writer-errors'
import {
  AUTOMATION_RUN_SNAPSHOT_MISS,
  type AutomationRunDelta
} from './profile-state-writer-protocol'

type RunHistory = { payloads: string[]; entries: (AutomationRunEntry | undefined)[] }

/** The run history the writer last committed, so a write can carry only the runs that changed. */
export class WriterAutomationRunSnapshot {
  private held: (RunHistory & { id: number }) | undefined

  forget(): void {
    this.held = undefined
  }

  /** Rebuilds the history a write names; the snapshot is dropped until that write commits. */
  resolve(request: { runPayloads?: readonly string[]; runDelta?: AutomationRunDelta }): RunHistory {
    const held = this.held
    this.held = undefined
    const history: RunHistory = { payloads: [], entries: [] }
    if (request.runPayloads !== undefined) {
      for (const payload of request.runPayloads) {
        addRun(history, payload)
      }
      return history
    }
    const delta = request.runDelta
    if (!delta || !held || held.id !== delta.base) {
      throw snapshotMiss()
    }
    for (const segment of delta.segments) {
      if (typeof segment === 'string') {
        addRun(history, segment)
        continue
      }
      const [start, count] = segment
      if (start + count > held.payloads.length) {
        throw snapshotMiss()
      }
      for (let index = start; index < start + count; index++) {
        history.payloads.push(held.payloads[index])
        history.entries.push(held.entries[index])
      }
    }
    return history
  }

  commit(id: number | undefined, history: RunHistory): void {
    this.held = id === undefined ? undefined : { id, ...history }
  }
}

export function parsedAutomationRuns(
  history: RunHistory
): ParsedAutomationRunsReplacement | undefined {
  return automationRunsFromEntries(history.entries.length, (index) => history.entries[index])
}

function addRun(history: RunHistory, payload: string): void {
  const entry = parseAutomationRunValue(JSON.parse(payload))
  // A run's JSON reserializes to the same text, so the row's copy stands in for it.
  history.payloads.push(entry?.payload ?? payload)
  history.entries.push(entry)
}

function snapshotMiss(): ProfileStateWriterError {
  return new ProfileStateWriterError(
    AUTOMATION_RUN_SNAPSHOT_MISS,
    'Profile state writer no longer holds the run history this write builds on',
    'known-failure'
  )
}
