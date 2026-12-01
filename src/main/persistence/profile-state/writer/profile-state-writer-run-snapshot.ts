import { isRecord } from '../documents/profile-state-document-validation'
import {
  automationRunsFromEntries,
  type AutomationRunEntry
} from '../automation-runs/profile-state-automation-runs-payload'
import type { ParsedAutomationRunsReplacement } from '../automation-runs/profile-state-automation-runs-model'
import { ProfileStateWriterError } from './profile-state-writer-errors'
import {
  AUTOMATION_RUN_SNAPSHOT_MISS,
  type AutomationRunDelta,
  type AutomationRunPersistedBase
} from './profile-state-writer-protocol'
import type { RehydratedAutomationRunSnapshot } from './profile-state-writer-run-rehydrate'

type RunHistory = {
  payloads: string[]
  entries: (AutomationRunEntry | undefined)[]
  /** Values this write parsed, by position; runs kept from the base history are parsed only if needed. */
  values: unknown[]
}

/** The run history the writer last committed, so a write can carry only the runs that changed. */
export class WriterAutomationRunSnapshot {
  private held:
    | { id: number; payloads: string[]; entries: (AutomationRunEntry | undefined)[] }
    | undefined

  forget(): void {
    this.held = undefined
  }

  /** Rebuilds the history a write names; the snapshot is dropped until that write commits. */
  resolve(
    request: { runPayloads?: readonly string[]; runDelta?: AutomationRunDelta },
    rehydrate?: (base: AutomationRunPersistedBase) => RehydratedAutomationRunSnapshot | undefined
  ): RunHistory {
    const held = this.held
    this.held = undefined
    const history: RunHistory = { payloads: [], entries: [], values: [] }
    if (request.runPayloads !== undefined) {
      for (const payload of request.runPayloads) {
        addRun(history, payload)
      }
      return history
    }
    const delta = request.runDelta
    if (!delta) {
      throw snapshotMiss()
    }
    const source:
      | { payloads: readonly string[]; entries: readonly (AutomationRunEntry | undefined)[] }
      | undefined =
      held && delta.base !== undefined && held.id === delta.base
        ? held
        : delta.persistedBase && rehydrate
          ? rehydrate(delta.persistedBase)
          : undefined
    if (!source) {
      throw snapshotMiss()
    }
    for (const segment of delta.segments) {
      if (typeof segment === 'string') {
        addRun(history, segment)
        continue
      }
      const [start, count] = segment
      if (start + count > source.payloads.length) {
        throw snapshotMiss()
      }
      for (let index = start; index < start + count; index++) {
        history.payloads.push(source.payloads[index])
        history.entries.push(source.entries[index])
      }
      history.values.length = history.payloads.length
    }
    return history
  }

  commit(id: number | undefined, history: RunHistory): void {
    this.held =
      id === undefined ? undefined : { id, payloads: history.payloads, entries: history.entries }
  }
}

export function parsedAutomationRuns(
  history: RunHistory
): ParsedAutomationRunsReplacement | undefined {
  return automationRunsFromEntries(history.entries)
}

/** The history as values, for one that per-run rows can't hold. */
export function automationRunValues(history: RunHistory): unknown[] {
  return history.payloads.map((payload, index) =>
    index in history.values ? history.values[index] : JSON.parse(payload)
  )
}

// Main sends each run as JSON.stringify's output, which parsing and reserializing reproduces exactly.
function addRun(history: RunHistory, payload: string): void {
  const value: unknown = JSON.parse(payload)
  history.values[history.payloads.length] = value
  history.payloads.push(payload)
  history.entries.push(
    isRecord(value) && typeof value.id === 'string' ? { id: value.id, payload } : undefined
  )
}

function snapshotMiss(): ProfileStateWriterError {
  return new ProfileStateWriterError(
    AUTOMATION_RUN_SNAPSHOT_MISS,
    'Profile state writer no longer holds the run history this write builds on',
    'known-failure'
  )
}
