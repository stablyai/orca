// Activity marks leave the persisted UI writer per key, never as whole maps: the host applies other devices'
// changes to the same maps, and a whole-map write would undo the ones this window hasn't seen yet.
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import {
  ACTIVITY_MARK_FIELDS,
  diffActivityMarks,
  isActivityMarkPatchEmpty,
  type ActivityMarks
} from '../../../../shared/agent-status/activity-marks/activity-mark-patch'
import type { PersistedUIWriteBaseline } from '../../store/slices/ui/persisted-ui-write-baseline'
import { requireActiveEnvironmentOrNull } from '@/web/runtime/client/web-runtime-session'
import { hostSupportsActivityMarks } from '@/runtime/activity-marks/activity-mark-host-sync'

/** Sends a desktop window's UI changes: the marks as a per-key patch, everything else as before. */
export function sendDesktopPersistedUIUpdates(
  updates: Partial<PersistedUIState>,
  baseline: PersistedUIWriteBaseline | null
): Promise<void> {
  const send = window.api.ui.setWithAck ?? window.api.ui.set
  const patchMarks = window.api.ui.patchActivityMarks
  const hasMarks = ACTIVITY_MARK_FIELDS.some((field) => updates[field] !== undefined)
  if (!hasMarks || !patchMarks || !baseline) {
    return send(updates)
  }
  const previous: Partial<ActivityMarks> = {}
  const next: Partial<ActivityMarks> = {}
  const rest: Partial<PersistedUIState> = { ...updates }
  for (const field of ACTIVITY_MARK_FIELDS) {
    const value = updates[field]
    delete rest[field]
    if (value !== undefined) {
      previous[field] = baseline[field]
      next[field] = value
    }
  }
  const patch = diffActivityMarks(previous, next)
  const writes: Promise<void>[] = []
  if (Object.keys(rest).length > 0) {
    writes.push(send(rest))
  }
  if (!isActivityMarkPatchEmpty(patch)) {
    writes.push(patchMarks.call(window.api.ui, patch))
  }
  return Promise.all(writes).then(() => undefined)
}

/** A web client's host keeps its read marks itself (activity-mark-host-sync), so ui.set must not resend them. */
export function webHostOwnsActivityMarks(): boolean {
  const environmentId = requireActiveEnvironmentOrNull()?.id
  return environmentId !== undefined && hostSupportsActivityMarks(environmentId)
}
