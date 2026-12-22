import {
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY,
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_UPDATE_REQUIRED_MESSAGE
} from '../../../src/shared/automations/automation-runtime-capabilities'
import type { AutomationDraft } from './automation-draft'

export class AutomationScheduleSpreadUpdateRequiredError extends Error {
  constructor() {
    super(AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_UPDATE_REQUIRED_MESSAGE)
    this.name = 'AutomationScheduleSpreadUpdateRequiredError'
  }
}

/**
 * Older hosts strip the opt-out, so a true draft (or an explicit false clearing a saved true)
 * must refuse visibly instead of saving spread. Support is only evidenced by a capability list
 * from the current connection's snapshot; a stale snapshot's list proves nothing about this host.
 */
export function assertAutomationDraftScheduleSpreadSupported(
  draft: { skipScheduleSpread?: boolean },
  capabilities: readonly string[],
  options: { snapshotCurrent?: boolean; previousSkipScheduleSpread?: boolean } = {}
): void {
  const supported =
    (options.snapshotCurrent ?? true) &&
    capabilities.includes(AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY)
  const clearsSavedOptOut =
    draft.skipScheduleSpread === false && options.previousSkipScheduleSpread === true
  if (!supported && (draft.skipScheduleSpread === true || clearsSavedOptOut)) {
    throw new AutomationScheduleSpreadUpdateRequiredError()
  }
}

/**
 * A create retry resends the params cached at the first submission, which later draft edits do
 * not change: gate the cached payload actually being sent, and the current draft, as they stand.
 */
export function assertAutomationCreateRetryScheduleSpreadSupported(
  cachedParams: { skipScheduleSpread?: boolean },
  currentDraft: Pick<AutomationDraft, 'skipScheduleSpread'>,
  capabilities: readonly string[],
  snapshotCurrent = true
): void {
  assertAutomationDraftScheduleSpreadSupported(cachedParams, capabilities, { snapshotCurrent })
  assertAutomationDraftScheduleSpreadSupported(currentDraft, capabilities, { snapshotCurrent })
}
