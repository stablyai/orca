import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  isFinalAutomationRunStatus,
  type AutomationDispatchResult,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import { markAutomationRunResultIgnored } from './automation-run-ignored-results'

export class AutomationRunNotFoundError extends Error {
  constructor() {
    super('Automation run not found.')
  }
}

/** Validates run identity/cancel preconditions and returns the run unchanged when the update is ignored. */
export function guardAutomationRunUpdate(
  previous: AutomationRun | undefined,
  result: AutomationDispatchResult
): { ignored: AutomationRun } | { previous: AutomationRun } {
  if (
    !previous ||
    (result.expectedAutomationId !== undefined &&
      previous.automationId !== result.expectedAutomationId)
  ) {
    throw new AutomationRunNotFoundError()
  }
  if (result.cancel) {
    if (isFinalAutomationRunStatus(previous.status)) {
      return { ignored: markAutomationRunResultIgnored(previous) }
    }
    // A launch still under way records its chat or terminal when it returns; cancelling before that would
    // leave its agent unlinked from the run. Startup settles a launch a restart cut.
    if (previous.status !== 'dispatched') {
      throw new Error('This run is still starting. Cancel it once it has started.')
    }
  }
  // A final run never reopens or switches to another final outcome; same-status metadata updates stay allowed.
  if (isFinalAutomationRunStatus(previous.status) && result.status !== previous.status) {
    return { ignored: markAutomationRunResultIgnored(previous) }
  }
  return { previous }
}

/** Rewrites of the same error (e.g. usage writes) keep its code and provider detail; a different
 *  error drops stale ones. */
export function resultErrorCodeFields(
  result: AutomationDispatchResult,
  previous: AutomationRun
): Pick<AutomationRun, 'errorCode' | 'errorParams' | 'providerDetail'> {
  // A cancelled run keeps its code: a late agent failure's would show over the cancel's.
  const cancelled = previous.error === AUTOMATION_RUN_CANCELLED_ERROR
  if (!(cancelled || result.error)) {
    return {}
  }
  const rewrite = !result.errorCode && result.error === previous.error
  const source = cancelled || rewrite ? previous : result
  const providerDetail =
    cancelled || (rewrite && result.providerDetail === undefined)
      ? previous.providerDetail
      : result.providerDetail
  return {
    ...(source.errorCode
      ? {
          errorCode: source.errorCode,
          ...(source.errorParams ? { errorParams: source.errorParams } : {})
        }
      : {}),
    ...(providerDetail ? { providerDetail } : {})
  }
}

/** A write that yields to a final outcome keeps the stored result and any output saved since. */
export function yieldToFinalOutcome(
  written: AutomationDispatchResult,
  stored: AutomationRun
): AutomationDispatchResult {
  // The write's screen is a fallback read earlier; output saved since stands.
  const { outputSnapshot: _o, ...withoutOutput } = written
  const result = stored.outputSnapshot ? withoutOutput : written
  if (!isFinalAutomationRunStatus(stored.status)) {
    return result
  }
  const { errorCode: _c, errorParams: _p, providerDetail: _d, ...rest } = result
  // The same error with no code of its own keeps the stored code and detail.
  return { ...rest, status: stored.status, error: stored.error }
}
