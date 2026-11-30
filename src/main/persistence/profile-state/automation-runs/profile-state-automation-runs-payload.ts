import { createHash } from 'node:crypto'
import { hashProfileStatePayload, isRecord } from '../documents/profile-state-document-validation'
import {
  AUTOMATION_RUNS_ABSENT,
  AUTOMATION_RUNS_ARRAY,
  AUTOMATION_RUNS_NULL,
  type AutomationRunPayload,
  type ParsedAutomationRunsReplacement
} from './profile-state-automation-runs-model'

export function parseAutomationRunsReplacement(
  payload: string | null
): ParsedAutomationRunsReplacement | undefined {
  if (payload === null) {
    return parseAutomationRunsValue(undefined)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return undefined
  }
  return parseAutomationRunsValue(parsed)
}

export function parseAutomationRunsValue(
  value: unknown
): ParsedAutomationRunsReplacement | undefined {
  if (value === undefined) {
    return { presence: AUTOMATION_RUNS_ABSENT, contentHash: '' }
  }
  if (value === null) {
    return { presence: AUTOMATION_RUNS_NULL, contentHash: hashProfileStatePayload('null') }
  }
  if (!Array.isArray(value)) {
    return undefined
  }
  return parseAutomationRunValues(value)
}

/** One run's stored row, without its position in the history. */
export type AutomationRunEntry = Omit<AutomationRunPayload, 'ordinal'>

export function parseAutomationRunValue(value: unknown): AutomationRunEntry | undefined {
  if (!isRecord(value) || typeof value.id !== 'string') {
    return undefined
  }
  const payload = JSON.stringify(value)
  if (payload === undefined) {
    return undefined
  }
  return { id: value.id, payload, contentHash: hashProfileStatePayload(payload) }
}

/** Undefined when a run is invalid or repeats an id, which per-run rows can't hold. */
export function automationRunsFromEntries(
  count: number,
  entryAt: (index: number) => AutomationRunEntry | undefined
): ParsedAutomationRunsReplacement | undefined {
  const ids = new Set<string>()
  const runs: AutomationRunPayload[] = []
  const aggregate = createHash('sha256').update('[')
  for (let ordinal = 0; ordinal < count; ordinal++) {
    const entry = entryAt(ordinal)
    if (entry === undefined || ids.has(entry.id)) {
      return undefined
    }
    if (ordinal > 0) {
      aggregate.update(',')
    }
    aggregate.update(entry.payload, 'utf8')
    ids.add(entry.id)
    runs.push({ id: entry.id, ordinal, payload: entry.payload, contentHash: entry.contentHash })
  }
  return {
    presence: AUTOMATION_RUNS_ARRAY,
    contentHash: aggregate.update(']').digest('hex'),
    runs
  }
}

export function parseAutomationRunValues(
  values: readonly unknown[]
): ParsedAutomationRunsReplacement | undefined {
  return automationRunsFromEntries(values.length, (index) => parseAutomationRunValue(values[index]))
}
