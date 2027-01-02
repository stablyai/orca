import type {
  RequestPermissionRequest,
  RequestPermissionResponse
} from '../generated/acp-protocol.generated'
import {
  acpLatestPermissionPick,
  acpPermissionPickVersion,
  acpRunningPermission
} from '../options/acp-live-permission-mode'
import * as childState from '../session/children/acp-structured-child'
import { externalPermissionReviewCacheKey } from './acp-external-permission-reviewer-cache-key'
import { isSafeReadOnlyExecuteFastPath } from './acp-external-permission-reviewer-fast-path'
import {
  formatExternalPermissionReviewerDenialNotice,
  normalizeReviewerToolLabel,
  scheduleAcpExternalReviewerDenialFollowUp
} from './acp-external-permission-reviewer-feedback'
import { loadSavedReviewContextMessages } from './acp-external-permission-reviewer-journal'
import {
  isExternalPermissionReviewEligible,
  MAX_CONSECUTIVE_REVIEWER_DENIALS,
  MAX_SESSION_REVIEWER_DENIALS,
  type AcpExternalPermissionReviewer,
  type ExternalPermissionReviewResult
} from './acp-external-permission-reviewer-protocol'
import { inspectExecutedLocalScriptPreview } from './acp-external-permission-reviewer-script-preview'
import type { AcpStructuredPrompts } from './acp-structured-prompts'

export { externalPermissionReviewCacheKey } from './acp-external-permission-reviewer-cache-key'

function isAcpPlanMode(
  child: Pick<childState.AcpStructuredChild, 'spec'>,
  modeValue: string | undefined
): boolean {
  if (!modeValue) {
    return false
  }
  const dialectPlanId = child.spec.dialect.interactionModes?.plan
  return modeValue === 'plan' || (dialectPlanId !== undefined && modeValue === dialectPlanId)
}

function readModeValue(child: childState.AcpStructuredChild): string | undefined {
  const value = child.options.configOptions.find(
    (option) => option.id === child.options.modeConfigId()
  )?.currentValue
  return typeof value === 'string' ? value : undefined
}

function resetGateState(
  child: childState.AcpStructuredChild,
  modeSignature: string,
  pickVersion: number,
  settingsSignature: string
) {
  return {
    child,
    modeSignature,
    pickVersion,
    settingsSignature,
    approvedKeys: new Set<string>(),
    inFlightReviews: new Map<string, Promise<ExternalPermissionReviewResult>>(),
    consecutiveDenials: 0,
    sessionDenials: 0,
    lastUserMessageEpoch: child.reviewContext?.userMessageEpoch ?? 0
  }
}

export type ExternalPermissionReviewGateOutcome =
  | { kind: 'resolved'; response: RequestPermissionResponse }
  | { kind: 'escalated'; decision: 'deny' | 'escalate'; reviewerAgent: string; reason: string }
  | null

/** Stateful session-scoped evaluator for delegating eligible ACP permission prompts to an external reviewer. */
export function createAcpExternalPermissionReviewGate(
  session: () => childState.AcpStructuredChild | null,
  prompts: AcpStructuredPrompts,
  externalReviewer: AcpExternalPermissionReviewer
) {
  let state: ReturnType<typeof resetGateState> | null = null

  return async (input: {
    expectedChild: childState.AcpStructuredChild
    request: RequestPermissionRequest
    signal: AbortSignal
    isDialectRequest: () => boolean
  }): Promise<ExternalPermissionReviewGateOutcome> => {
    const activeChild = session()
    const activeModeValue = activeChild ? readModeValue(activeChild) : undefined
    const activeInPlanMode = activeChild ? isAcpPlanMode(activeChild, activeModeValue) : false
    if (activeInPlanMode) {
      state = null
      return null
    }
    if (
      activeChild !== input.expectedChild ||
      !childState.isAcpReadySession(activeChild) ||
      activeChild.turns?.acceptsRequests !== true
    ) {
      return null
    }
    const activeRunning = acpRunningPermission(activeChild)
    const modeSignature = `${activeChild.permission}:${activeRunning ?? ''}:${activeModeValue ?? ''}`
    const pickVersion = acpPermissionPickVersion(activeChild)
    const isSubagent =
      activeChild.spec.dialect.toolCallAgentId?.(
        input.request.sessionId,
        input.request.toolCall.toolCallId
      ) !== undefined
    const initialSettings = externalReviewer.readSettings()
    const initialSignature = JSON.stringify(initialSettings ?? null)
    if (
      state?.child !== activeChild ||
      state.modeSignature !== modeSignature ||
      state.pickVersion !== pickVersion ||
      state.settingsSignature !== initialSignature
    ) {
      state = resetGateState(activeChild, modeSignature, pickVersion, initialSignature)
    }
    // Reset the consecutive-denial streak whenever the user sends a fresh prompt.
    const currentUserEpoch = activeChild.reviewContext?.userMessageEpoch ?? 0
    if (currentUserEpoch !== state.lastUserMessageEpoch) {
      state.lastUserMessageEpoch = currentUserEpoch
      state.consecutiveDenials = 0
    }
    const reviewerSettings = isExternalPermissionReviewEligible({
      settings: initialSettings,
      agent: activeChild.spec.agent,
      permission: activeChild.permission,
      runningPermission: activeRunning,
      latestPick: acpLatestPermissionPick(activeChild),
      inPlanMode: activeInPlanMode,
      request: input.request,
      isDialectRequest: input.isDialectRequest(),
      isSubagent,
      consecutiveDenials: state.consecutiveDenials,
      sessionDenials: state.sessionDenials
    })
    if (!reviewerSettings) {
      if (!initialSettings?.enabled) {
        state = null
      } else if (
        state.consecutiveDenials >= MAX_CONSECUTIVE_REVIEWER_DENIALS ||
        state.sessionDenials >= MAX_SESSION_REVIEWER_DENIALS
      ) {
        const cappedSettings = isExternalPermissionReviewEligible({
          settings: initialSettings,
          agent: activeChild.spec.agent,
          permission: activeChild.permission,
          runningPermission: activeRunning,
          latestPick: acpLatestPermissionPick(activeChild),
          inPlanMode: activeInPlanMode,
          request: input.request,
          isDialectRequest: input.isDialectRequest(),
          isSubagent,
          consecutiveDenials: 0,
          sessionDenials: 0
        })
        if (cappedSettings) {
          return {
            kind: 'escalated',
            decision: 'escalate',
            reviewerAgent: cappedSettings.agentId,
            reason:
              state.sessionDenials >= MAX_SESSION_REVIEWER_DENIALS
                ? 'External reviewer paused after reaching the session denial limit; review manually.'
                : 'External reviewer paused after repeated denials; approve or reply to resume.'
          }
        }
      }
      return null
    }
    const settingsSignature = JSON.stringify(reviewerSettings)
    if (state.settingsSignature !== settingsSignature) {
      state = resetGateState(activeChild, modeSignature, pickVersion, settingsSignature)
    }
    const allow = input.request.options.find((option) => option.kind === 'allow_once')
    if (!allow) {
      return null
    }
    // Deterministic zero-latency fast path for provably read-only developer commands when no custom user policy overrides defaults.
    if (!reviewerSettings.policy?.trim() && isSafeReadOnlyExecuteFastPath(input.request)) {
      state.consecutiveDenials = 0
      return {
        kind: 'resolved',
        response: { outcome: { outcome: 'selected', optionId: allow.optionId } }
      }
    }
    const reviewState = state
    const withdrawalGeneration = prompts.withdrawalGeneration
    const scriptPreview =
      input.request.toolCall.kind === 'execute'
        ? await inspectExecutedLocalScriptPreview(input.request, {
            cwd: activeChild.cwd,
            ...(activeChild.visualsScratchFolder
              ? { scratchFolder: activeChild.visualsScratchFolder }
              : {})
          })
        : null
    if (
      input.request.toolCall.kind === 'execute' &&
      (input.signal.aborted ||
        prompts.withdrawalGeneration !== withdrawalGeneration ||
        session() !== activeChild)
    ) {
      return { kind: 'resolved', response: { outcome: { outcome: 'cancelled' } } }
    }
    const cacheKey = externalPermissionReviewCacheKey(
      input.request,
      activeChild.cwd,
      scriptPreview?.sha256
    )
    if (cacheKey !== null && state.approvedKeys.has(cacheKey)) {
      return {
        kind: 'resolved',
        response: { outcome: { outcome: 'selected', optionId: allow.optionId } }
      }
    }
    const tracker = activeChild.reviewContext
    const savedLoader = externalReviewer.readSavedUserMessages
    if (tracker && savedLoader && !tracker.hasLoadedSavedUserMessages) {
      const assistantLoader = externalReviewer.readSavedLastAssistantMessage
      await loadSavedReviewContextMessages(
        tracker,
        (signal) => savedLoader(activeChild.sessionId, signal),
        input.signal,
        assistantLoader ? (signal) => assistantLoader(activeChild.sessionId, signal) : undefined
      )
      if (
        input.signal.aborted ||
        prompts.withdrawalGeneration !== withdrawalGeneration ||
        session() !== activeChild
      ) {
        return { kind: 'resolved', response: { outcome: { outcome: 'cancelled' } } }
      }
    }
    const context = tracker?.snapshot({
      excludeToolCallId: input.request.toolCall.toolCallId,
      scratchFolder: activeChild.visualsScratchFolder
    })
    const runReview = (): Promise<ExternalPermissionReviewResult> =>
      externalReviewer
        .review({
          agent: activeChild.spec.agent,
          cwd: activeChild.cwd,
          request: input.request,
          settings: reviewerSettings,
          ...(context ? { context } : {}),
          ...(scriptPreview ? { scriptPreview } : {}),
          signal: input.signal
        })
        .catch(() => ({
          decision: 'escalate' as const,
          reason: 'External permission reviewer failed.'
        }))
    // Deduplicate concurrent identical reviews so parallel tool calls do not spawn competing reviewer CLIs.
    let reviewPromise = cacheKey !== null ? reviewState.inFlightReviews.get(cacheKey) : undefined
    const ownsInFlight = reviewPromise === undefined
    if (!reviewPromise) {
      reviewPromise = runReview()
      if (cacheKey !== null) {
        reviewState.inFlightReviews.set(cacheKey, reviewPromise)
      }
    }
    let review: ExternalPermissionReviewResult
    try {
      review = await reviewPromise
      // If a shared in-flight leader was aborted/failed while this caller is still live, run an isolated review.
      if (!ownsInFlight && review.decision === 'escalate' && !input.signal.aborted) {
        review = await runReview()
      }
    } finally {
      if (
        ownsInFlight &&
        cacheKey !== null &&
        reviewState.inFlightReviews.get(cacheKey) === reviewPromise
      ) {
        reviewState.inFlightReviews.delete(cacheKey)
      }
    }
    const current = session()
    if (
      input.signal.aborted ||
      prompts.withdrawalGeneration !== withdrawalGeneration ||
      current !== activeChild ||
      !childState.isAcpReadySession(current) ||
      !current.turns?.acceptsRequests
    ) {
      return { kind: 'resolved', response: { outcome: { outcome: 'cancelled' } } }
    }
    const currentModeValue = readModeValue(current)
    const currentRunning = acpRunningPermission(current)
    const currentSignature = `${current.permission}:${currentRunning ?? ''}:${currentModeValue ?? ''}`
    const currentVersion = acpPermissionPickVersion(current)
    const stateUnchanged =
      currentSignature === modeSignature &&
      currentVersion === pickVersion &&
      state?.child === current &&
      state.modeSignature === currentSignature &&
      state.pickVersion === currentVersion &&
      state.settingsSignature === settingsSignature
    const afterSettings = isExternalPermissionReviewEligible({
      settings: externalReviewer.readSettings(),
      agent: current.spec.agent,
      permission: current.permission,
      runningPermission: currentRunning,
      latestPick: acpLatestPermissionPick(current),
      inPlanMode: isAcpPlanMode(current, currentModeValue),
      request: input.request,
      isDialectRequest: input.isDialectRequest(),
      isSubagent,
      consecutiveDenials: state?.consecutiveDenials ?? 0,
      sessionDenials: state?.sessionDenials ?? 0
    })
    if (
      afterSettings === null ||
      JSON.stringify(afterSettings) !== settingsSignature ||
      !stateUnchanged
    ) {
      // Only reset when the review's own state is still current and mode/pick/settings changed.
      if (
        state === reviewState &&
        (!stateUnchanged || externalReviewer.readSettings()?.enabled !== true)
      ) {
        state = null
      }
      return null
    }
    if (review.decision === 'approve') {
      state.consecutiveDenials = 0
      if (review.forSession === true && cacheKey !== null) {
        state.approvedKeys.add(cacheKey)
      }
      return {
        kind: 'resolved',
        response: { outcome: { outcome: 'selected', optionId: allow.optionId } }
      }
    }
    if (review.decision === 'deny') {
      state.consecutiveDenials += 1
      state.sessionDenials += 1
      const reject = input.request.options.find((option) => option.kind === 'reject_once')
      // Below the Claude-Auto-Mode-style circuit-breaker caps (3 consecutive or 20 total/session),
      // deny autonomously: show a visible non-interactive notice and steer the agent with reason + guidance.
      if (
        reject &&
        state.consecutiveDenials < MAX_CONSECUTIVE_REVIEWER_DENIALS &&
        state.sessionDenials < MAX_SESSION_REVIEWER_DENIALS
      ) {
        const entry = {
          reviewerAgent: reviewerSettings.agentId,
          toolCallId: input.request.toolCall.toolCallId,
          toolLabel: normalizeReviewerToolLabel(
            input.request.toolCall.title,
            input.request.toolCall.name
          ),
          reason: review.reason,
          ...(review.guidance ? { guidance: review.guidance } : {})
        }
        prompts.emitSystemNotice?.(
          `external-reviewer-deny:${input.request.toolCall.toolCallId}:${state.consecutiveDenials}`,
          formatExternalPermissionReviewerDenialNotice(entry)
        )
        scheduleAcpExternalReviewerDenialFollowUp(session, current, entry)
        return {
          kind: 'resolved',
          response: { outcome: { outcome: 'selected', optionId: reject.optionId } }
        }
      }
      return {
        kind: 'escalated',
        decision: 'deny',
        reviewerAgent: reviewerSettings.agentId,
        reason: review.reason
      }
    }
    return {
      kind: 'escalated',
      decision: 'escalate',
      reviewerAgent: reviewerSettings.agentId,
      reason: review.reason
    }
  }
}
