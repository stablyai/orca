import { hashProfileStatePayload } from '../documents/profile-state-document-validation'
import { ProfileStateWriterError } from '../writer/profile-state-writer-errors'
import type {
  AutomationRunsPatchInput,
  ProfileStateAutomationRunPatchEntry,
  ProfileStateAutomationRunsPatch
} from './profile-state-automation-runs-model'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

export const PROFILE_STATE_AUTOMATION_RUNS_PATCH_FALLBACK_CODE =
  'profile-state-automation-runs-patch-fallback'

export type ValidatedAutomationRunPatchEntry = {
  readonly id: string
  readonly payload: string
  readonly contentHash: string
}

export function automationRunsPatchFallbackError(message: string): ProfileStateWriterError {
  return new ProfileStateWriterError(
    PROFILE_STATE_AUTOMATION_RUNS_PATCH_FALLBACK_CODE,
    message,
    'known-failure'
  )
}

export function isAutomationRunsPatchFallbackError(error: unknown): boolean {
  return (
    error instanceof ProfileStateWriterError &&
    error.code === PROFILE_STATE_AUTOMATION_RUNS_PATCH_FALLBACK_CODE
  )
}

export function isEmptyProfileStateAutomationRunsPatch(
  patch: Pick<ProfileStateAutomationRunsPatch, 'deletes' | 'updates' | 'appends'>
): boolean {
  return patch.deletes.length === 0 && patch.updates.length === 0 && patch.appends.length === 0
}

function isPatchEntry(value: unknown): value is ProfileStateAutomationRunPatchEntry {
  return isPlainRecord(value) && typeof value.id === 'string' && typeof value.payload === 'string'
}

export function isProfileStateAutomationRunsPatch(
  value: unknown
): value is ProfileStateAutomationRunsPatch {
  return (
    isPlainRecord(value) &&
    Array.isArray(value.deletes) &&
    value.deletes.every((id: unknown) => typeof id === 'string') &&
    Array.isArray(value.updates) &&
    value.updates.every(isPatchEntry) &&
    Array.isArray(value.appends) &&
    value.appends.every(isPatchEntry)
  )
}

/** Serialize only changed and appended runs on main; never touches unchanged history. */
export function serializeAutomationRunsPatch(
  patch: AutomationRunsPatchInput
): ProfileStateAutomationRunsPatch {
  const serializeEntry = (run: unknown): ProfileStateAutomationRunPatchEntry => {
    const payload = JSON.stringify(run)
    if (payload === undefined) {
      throw new Error('Automation run is not serializable')
    }
    const id = isPlainRecord(run) && typeof run.id === 'string' ? run.id : undefined
    if (id === undefined) {
      throw new Error('Automation run patch entry is missing a valid string id')
    }
    return { id, payload }
  }
  return {
    deletes: [...patch.deletes],
    updates: patch.updates.map(serializeEntry),
    appends: patch.appends.map(serializeEntry)
  }
}

export function validateAutomationRunsPatchEntries(patch: ProfileStateAutomationRunsPatch): {
  deleteSet: Set<string>
  updateMap: Map<string, ValidatedAutomationRunPatchEntry>
  appends: ValidatedAutomationRunPatchEntry[]
} {
  if (!isProfileStateAutomationRunsPatch(patch)) {
    throw new Error('Automation runs patch is malformed')
  }
  const deleteSet = new Set<string>()
  for (const id of patch.deletes) {
    if (deleteSet.has(id)) {
      throw new Error(`Automation runs patch repeats deleted run id: ${id}`)
    }
    deleteSet.add(id)
  }
  const parseEntry = (
    entry: ProfileStateAutomationRunPatchEntry
  ): ValidatedAutomationRunPatchEntry => {
    let parsed: unknown
    try {
      parsed = JSON.parse(entry.payload)
    } catch {
      throw new Error(`Automation run patch payload is invalid JSON: ${entry.id}`)
    }
    if (!isPlainRecord(parsed) || parsed.id !== entry.id) {
      throw new Error(`Automation run patch identity mismatch: ${entry.id}`)
    }
    return {
      id: entry.id,
      payload: entry.payload,
      contentHash: hashProfileStatePayload(entry.payload)
    }
  }
  const updateMap = new Map<string, ValidatedAutomationRunPatchEntry>()
  for (const entry of patch.updates) {
    if (updateMap.has(entry.id) || deleteSet.has(entry.id)) {
      throw new Error(`Automation runs patch repeats updated run id: ${entry.id}`)
    }
    updateMap.set(entry.id, parseEntry(entry))
  }
  const appendIds = new Set<string>()
  const appends: ValidatedAutomationRunPatchEntry[] = []
  for (const entry of patch.appends) {
    if (appendIds.has(entry.id) || updateMap.has(entry.id)) {
      throw automationRunsPatchFallbackError(
        `Automation runs patch repeats appended run id: ${entry.id}`
      )
    }
    appendIds.add(entry.id)
    appends.push(parseEntry(entry))
  }
  return { deleteSet, updateMap, appends }
}
