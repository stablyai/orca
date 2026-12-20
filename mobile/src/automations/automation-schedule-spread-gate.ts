import {
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY,
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_UPDATE_REQUIRED_MESSAGE
} from '../../../src/shared/automations/automation-runtime-capabilities'
import type { AutomationDraft } from './automation-draft'

/** Older hosts strip the opt-out, so a true draft must refuse visibly instead of saving spread. */
export function assertAutomationDraftScheduleSpreadSupported(
  draft: { skipScheduleSpread?: boolean },
  capabilities: readonly string[]
): void {
  if (
    draft.skipScheduleSpread &&
    !capabilities.includes(AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY)
  ) {
    throw new Error(AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_UPDATE_REQUIRED_MESSAGE)
  }
}

/**
 * A create retry resends the params cached at the first submission, which later draft edits do
 * not change: gate the cached payload actually being sent, and the current draft, as they stand.
 */
export function assertAutomationCreateRetryScheduleSpreadSupported(
  cachedParams: { skipScheduleSpread?: boolean },
  currentDraft: Pick<AutomationDraft, 'skipScheduleSpread'>,
  capabilities: readonly string[]
): void {
  assertAutomationDraftScheduleSpreadSupported(cachedParams, capabilities)
  assertAutomationDraftScheduleSpreadSupported(currentDraft, capabilities)
}
