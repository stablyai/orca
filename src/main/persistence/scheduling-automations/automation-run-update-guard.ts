import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  isFinalAutomationRunStatus,
  type AutomationDispatchResult,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import { markAutomationRunResultIgnored } from './automation-run-ignored-results'
import { normalizeSetupSkippedContent } from './automation-setup-skipped-content'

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
  // A final run never reopens, and a cancelled one stays cancelled: a launch, watcher or bot completion
  // that answers after the cancel must not revive or relabel it.
  if (
    isFinalAutomationRunStatus(previous.status) &&
    (!isFinalAutomationRunStatus(result.status) ||
      (previous.error === AUTOMATION_RUN_CANCELLED_ERROR && result.status !== previous.status))
  ) {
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

export function resultDeliveryFields(
  result: AutomationDispatchResult,
  current: AutomationRun,
  now: number
): Pick<
  AutomationRun,
  | 'dispatchedAt'
  | 'handledInTurn'
  | 'deliverOnlyHash'
  | 'deliverOnlyDeduped'
  | 'ownsRunChat'
  | 'deleteChatAfterRun'
  | 'launchHadDelivery'
  | 'setupSkippedReason'
  | 'setupSkippedContent'
> {
  const deliverOnlyHash = result.deliverOnlyHash ?? current.deliverOnlyHash
  const deliverOnlyDeduped = result.deliverOnlyDeduped ?? current.deliverOnlyDeduped
  const ownsRunChat = result.ownsRunChat ?? current.ownsRunChat
  const deleteChatAfterRun = result.deleteChatAfterRun ?? current.deleteChatAfterRun
  const launchHadDelivery = result.launchHadDelivery ?? current.launchHadDelivery
  return {
    dispatchedAt:
      result.status === 'dispatched'
        ? (result.dispatchedAt ?? now)
        : (result.dispatchedAt ?? current.dispatchedAt),
    ...(result.handledInTurn ? { handledInTurn: true as const } : {}),
    ...(deliverOnlyHash ? { deliverOnlyHash } : {}),
    ...(deliverOnlyDeduped ? { deliverOnlyDeduped: true as const } : {}),
    ...(ownsRunChat !== undefined ? { ownsRunChat } : {}),
    ...(deleteChatAfterRun !== undefined ? { deleteChatAfterRun } : {}),
    ...(launchHadDelivery !== undefined ? { launchHadDelivery } : {}),
    ...(result.setupSkippedReason === 'setup-changed'
      ? {
          setupSkippedReason: result.setupSkippedReason,
          ...normalizeSetupSkippedContent(result.setupSkippedContent)
        }
      : {})
  }
}
