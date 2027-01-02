// Non-throwing desktop telemetry helpers for bot switches and Slack question cards.
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type {
  BotAgentSwitchFailureReason,
  BotAgentSwitchOrigin,
  SlackQuestionCardAnswerFailureReason,
  SlackQuestionCardPostFailureReason,
  SlackQuestionCardUnconfirmedReason
} from '#shared/telemetry/schemas/telemetry-bot-outcome-schemas'
import { isTelemetryEnabled, track } from './client'
import { hasBotOutcomeSessionBudget, registerEventSamplingSessionReset } from './event-sampling'

export type BotAgentSwitchFailure = BotAgentSwitchFailureReason
type TypedBy = { by: string; phone?: string; own?: boolean }
type ChangedBy = { via?: string; by?: { kind: string } }
type StagedTarget = { agent?: string; changedBy?: ChangedBy }
type SwitchRecord = { sessionId: string; provider: string; location: { workspaceId: string } }
type SwitchTarget = { provider: string; source?: string; typedBy?: TypedBy; changedBy?: ChangedBy }
type BotOutcomeEventName = 'bot_agent_switch' | 'slack_question_card' | 'bot_workspace_cleanup_run'
type BotSwitchSurface = 'settings' | 'bot_set' | 'composer'
export type BotOwnerHomeSwitchCheck<Rec = SwitchRecord> = (
  record: Rec,
  targetAgent: string,
  typedBy?: TypedBy
) => boolean
type SwitchedHook<Rec = SwitchRecord> =
  | { isOwnerHomeSwitch?: BotOwnerHomeSwitchCheck<Rec> }
  | undefined
export type BotAgentSwitchStageEvent =
  | { kind: 'requested' }
  | { kind: 'failed'; reason: BotAgentSwitchFailure }
export type SlackAnswerErrorStage = {
  reason: 'answer_lookup_failed' | 'answer_write_failed' | 'done'
}
export type SlackQuestionCardPostPass = ReturnType<typeof createSlackQuestionCardPostPass>

const MAX_COUNT = 65_535
const MAX_REMEMBERED_KEYS = 500

const reportedPosts = new Set<string>()
const reportedRefusals = new Set<string>()
const committedSwitchRecords = new WeakSet<object>()
registerEventSamplingSessionReset(() => {
  reportedPosts.clear()
  reportedRefusals.clear()
})

export const clamp = (count: number) =>
  Number.isFinite(count) && count > 0 ? Math.min(MAX_COUNT, count | 0) : 0

export const safe = (run: () => boolean) => {
  try {
    return run()
  } catch {
    return false
  }
}

export const canEmit = (name: BotOutcomeEventName) =>
  safe(() => isTelemetryEnabled() && hasBotOutcomeSessionBudget(name))

export const emit = <Name extends BotOutcomeEventName>(name: Name, props: EventProps<Name>) =>
  safe(() => canEmit(name) && track(name, props))

const remember = (keys: Set<string>, key: string) => {
  if (keys.size >= MAX_REMEMBERED_KEYS && !keys.has(key)) {
    keys.delete(keys.values().next().value!)
  }
  keys.add(key)
}

export function sumReasons<Reason extends string>(
  countByReason: ReadonlyMap<Reason, number>,
  fallback: Reason
) {
  const counted = [...countByReason.entries()].filter(([, count]) => count > 0)
  if (counted.length <= 1) {
    return { reason: counted[0]?.[0] ?? fallback }
  }
  const countFields = Object.fromEntries(
    counted.map(([reason, count]) => [`${reason}_count`, clamp(count)])
  )
  return { reason: 'multiple' as const, ...countFields }
}

const emitSwitch = (
  surface: BotSwitchSurface,
  origin: BotAgentSwitchOrigin,
  failure?: BotAgentSwitchFailure
) => {
  const outcome = failure
    ? { result: 'failed' as const, reason: failure }
    : { result: 'success' as const }
  return emit('bot_agent_switch', { surface, origin, ...outcome })
}

const CATALOG_FAILURE_REASONS: Record<string, BotAgentSwitchFailure> = {
  cliMissing: 'cli_missing',
  notSignedIn: 'signed_out',
  agentCommandNotRunnable: 'command_unrunnable'
}
export const catalogSwitchFailureReason = (
  waitExpired?: boolean,
  unavailableReason?: string
): BotAgentSwitchFailure => {
  if (waitExpired) {
    return 'catalog_timeout'
  }
  return CATALOG_FAILURE_REASONS[unavailableReason ?? ''] ?? 'catalog_unavailable'
}

const SYNC_FAILURE_REASONS = {
  host_unavailable: 'host_unavailable',
  failed: 'launch_sync_failed'
} as const
type UpdateRequestContext = {
  clientKind?: string
  caller?: { kind?: string }
  pairedDeviceId?: string
}
const botUpdateSwitchOrigin = (
  calledByAgent: boolean,
  context: UpdateRequestContext
): BotAgentSwitchOrigin => {
  const callerKind = context.caller?.kind
  if (calledByAgent) {
    return 'cli'
  }
  if (context.clientKind === 'mobile') {
    return 'mobile'
  }
  if (callerKind === 'desktop') {
    return 'desktop'
  }
  if (callerKind === 'paired-device' || context.pairedDeviceId?.trim()) {
    return 'paired'
  }
  return 'unattributed'
}
export function createBotUpdateSwitchTracker(
  surface: 'settings' | 'bot_set',
  calledByAgent: boolean,
  context: UpdateRequestContext
) {
  const origin = botUpdateSwitchOrigin(calledByAgent, context)
  let switchRequested = false
  let firstFailure: BotAgentSwitchFailure | undefined
  return {
    onStage: (stage: BotAgentSwitchStageEvent): void => {
      if (stage.kind === 'failed') {
        firstFailure ??= stage.reason
      }
      switchRequested = true
    },
    onFail: (error: unknown): never => {
      if (switchRequested) {
        const invalidArgument = error instanceof Error && error.name === 'InvalidArgumentError'
        emitSwitch(
          surface,
          origin,
          firstFailure ?? (invalidArgument ? 'invalid_setup' : 'save_failed')
        )
      }
      throw error
    },
    onSynced: (status: 'synced' | 'host_unavailable' | 'superseded' | 'failed'): void => {
      if (status !== 'superseded') {
        emitSwitch(surface, origin, status === 'synced' ? undefined : SYNC_FAILURE_REASONS[status])
      }
    }
  }
}

const composerSwitchOrigin = (typedBy?: TypedBy, changedBy?: ChangedBy): BotAgentSwitchOrigin => {
  if (typedBy?.by === 'host') {
    return 'desktop'
  }
  if (typedBy?.by === 'agent') {
    return 'cli'
  }
  if (typedBy?.by === 'device') {
    return typedBy.phone?.trim() ? 'mobile' : 'paired'
  }
  if (changedBy?.by?.kind === 'device') {
    return 'paired'
  }
  if (changedBy?.via === 'composer') {
    return 'desktop'
  }
  if (changedBy?.via === 'cli') {
    return 'cli'
  }
  return 'unattributed'
}

const isOwnerHomeSwitch = <Rec>(
  hook: SwitchedHook<Rec>,
  record: Rec,
  targetAgent: string,
  typedBy?: TypedBy
) =>
  Boolean(
    hook?.isOwnerHomeSwitch && safe(() => hook.isOwnerHomeSwitch!(record, targetAgent, typedBy))
  )

const wasChangedOutsideComposer = (selection?: { changedBy?: ChangedBy }) =>
  selection?.changedBy?.via === 'settings' || selection?.changedBy?.via === 'cli'

export const markBotComposerSwitchCommitted = (record: object): void => {
  committedSwitchRecords.add(record)
}

type SwitchCommitOptions = {
  /** Who typed the message; wins over the target's own `typedBy`. */
  tb?: TypedBy
  /** The switch came from a connector, which is never counted. */
  conn?: boolean
  fail?: 'provider_commit_failed' | 'home_sync_failed'
}
export const reportBotComposerSwitchCommit = <Rec extends SwitchRecord>(
  hook: SwitchedHook<Rec>,
  record: Rec,
  target: SwitchTarget,
  options?: SwitchCommitOptions
) => {
  const typedBy = options?.tb ?? target.typedBy
  if (
    options?.conn ||
    target.source === 'default-follow' ||
    record.provider === target.provider ||
    !canEmit('bot_agent_switch') ||
    !isOwnerHomeSwitch(hook, record, target.provider, typedBy)
  ) {
    return false
  }
  return emitSwitch('composer', composerSwitchOrigin(typedBy, target.changedBy), options?.fail)
}

export const onBotComposerSwitchError =
  <Rec extends SwitchRecord>(
    deps: { onProviderSwitched?: SwitchedHook<Rec> },
    record: Rec,
    target: SwitchTarget
  ) =>
  (error: unknown): never => {
    const pickedInComposer = target.typedBy || target.changedBy?.via === 'composer'
    if (!committedSwitchRecords.has(record) && pickedInComposer) {
      reportBotComposerSwitchCommit(deps.onProviderSwitched, record, target, {
        fail: 'provider_commit_failed'
      })
    }
    throw error
  }

const REFUSAL_REASONS: Record<string, BotAgentSwitchFailure> = {
  approvals: 'approvals',
  unavailable: 'agent_unavailable',
  noAccount: 'no_account'
}
type RefusedSwitchRecord = { stagedTargetSelection?: StagedTarget }
type SwitchRefusalOptions = {
  origin?: string
  /** The target the message was sent with; a key with no value means it was sent without one. */
  exp?: string | StagedTarget | null
  changedBy?: ChangedBy
  cause?: string
  typedBy?: TypedBy
}
export const reportBotComposerSwitchRefusal = <Rec extends RefusedSwitchRecord>(
  hook: SwitchedHook<Rec>,
  record: Rec,
  targetAgent: string,
  options: SwitchRefusalOptions
) => {
  const sentTarget = options.exp && typeof options.exp === 'object' ? options.exp : undefined
  const sentWithoutTarget = 'exp' in options && !options.exp
  if (
    options.origin !== 'client' ||
    sentWithoutTarget ||
    wasChangedOutsideComposer(sentTarget) ||
    !canEmit('bot_agent_switch') ||
    !isOwnerHomeSwitch(hook, record, targetAgent, options.typedBy)
  ) {
    return false
  }
  const staged = record.stagedTargetSelection
  const stagedChangedBy =
    staged && !wasChangedOutsideComposer(staged) && staged.agent === targetAgent
      ? staged.changedBy
      : undefined
  const changedBy = options.changedBy ?? sentTarget?.changedBy ?? stagedChangedBy
  const reason = REFUSAL_REASONS[options.cause ?? ''] ?? 'target_lookup_failed'
  return emitSwitch('composer', composerSwitchOrigin(options.typedBy, changedBy), reason)
}

const HTTP_FAILURE_REASONS: Record<number, SlackQuestionCardPostFailureReason> = {
  400: 'invalid_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'endpoint_missing',
  413: 'too_large',
  422: 'invalid_request',
  429: 'rate_limited'
}
export const slackPostFailureReasonForHttpStatus = (
  status: number | null
): SlackQuestionCardPostFailureReason => {
  if (status === null) {
    return 'network'
  }
  return HTTP_FAILURE_REASONS[status] ?? (status >= 500 ? 'service_error' : 'request_rejected')
}

const emitSlackOnce = (
  reportedKeys: Set<string>,
  key: string,
  props: EventProps<'slack_question_card'>
) => {
  const emitted =
    canEmit('slack_question_card') && !reportedKeys.has(key) && emit('slack_question_card', props)
  if (emitted) {
    remember(reportedKeys, key)
  }
  return emitted
}

export function createSlackQuestionCardPostPass(isActive: () => boolean = () => true) {
  const enabledAtStart = canEmit('slack_question_card')
  let posted = 0
  let failed = 0
  const failureCounts = new Map<SlackQuestionCardPostFailureReason, number>()
  const countedKeys = new Set<string>()
  const countOnce = (key: string) => {
    const isNew =
      enabledAtStart &&
      safe(isTelemetryEnabled) &&
      safe(isActive) &&
      !reportedPosts.has(key) &&
      !countedKeys.has(key)
    if (isNew) {
      remember(countedKeys, key)
    }
    return isNew
  }
  return {
    notePosted: (key: string) => {
      posted += countOnce(key) ? 1 : 0
      return posted
    },
    failIf: (condition: boolean, key: string, reason: SlackQuestionCardPostFailureReason): void => {
      if (condition && countOnce(key)) {
        failed += 1
        failureCounts.set(reason, (failureCounts.get(reason) ?? 0) + 1)
      }
    },
    flush: (active = true) => {
      const posted_count = clamp(posted)
      const failed_count = clamp(failed)
      let result: 'posted' | 'failed' | 'partial' = 'partial'
      if (failed_count === 0) {
        result = 'posted'
      } else if (posted_count === 0) {
        result = 'failed'
      }
      const failureFields = failed_count > 0 ? sumReasons(failureCounts, 'drain_failed') : {}
      const emitted =
        enabledAtStart &&
        active &&
        (posted_count > 0 || failed_count > 0) &&
        safe(isActive) &&
        emit('slack_question_card', {
          operation: 'post',
          result,
          posted_count,
          failed_count,
          ...failureFields
        })
      if (emitted) {
        countedKeys.forEach((key) => remember(reportedPosts, key))
      }
      posted = 0
      failed = 0
      failureCounts.clear()
      countedKeys.clear()
      return emitted
    }
  }
}

export async function runSlackQuestionCardPostPass<T>(
  isActive: () => boolean,
  run: (postPass: SlackQuestionCardPostPass) => Promise<T>
): Promise<T> {
  const postPass = createSlackQuestionCardPostPass(isActive)
  try {
    return await run(postPass)
  } finally {
    postPass.flush(true)
  }
}

export function reportSlackQuestionCardConfirm(
  requestKey: string,
  result: 'posted' | 'failed' | 'queued_unconfirmed',
  reason?: SlackQuestionCardPostFailureReason | SlackQuestionCardUnconfirmedReason
) {
  return emitSlackOnce(reportedPosts, requestKey, {
    operation: 'post',
    result,
    posted_count: result === 'posted' ? 1 : 0,
    failed_count: result === 'failed' ? 1 : 0,
    ...(reason ? { reason } : {})
  })
}

export const reportSlackQuestionCardAnswered = () =>
  emit('slack_question_card', { operation: 'answer', result: 'answered' })

export const reportSlackQuestionCardAnswerFailed = (
  reason: SlackQuestionCardAnswerFailureReason,
  deliveryId: string
) => emitSlackOnce(reportedRefusals, deliveryId, { operation: 'answer', result: 'failed', reason })

export const askPressRefuser =
  (deliveryId: string) =>
  <Reason extends 'prompt_unsupported' | 'prompt_not_pending'>(
    reason: Reason,
    cause: SlackQuestionCardAnswerFailureReason
  ) => {
    reportSlackQuestionCardAnswerFailed(cause, deliveryId)
    return { outcome: 'refused' as const, reason }
  }

type SlackAnswerResult = { outcome?: string; reason?: string } | null
export async function runSlackAnswerWithTelemetry<T extends SlackAnswerResult>(
  deliveryId: string,
  run: (stage: SlackAnswerErrorStage) => Promise<T>,
  reportRefusals = false
): Promise<T> {
  const stage: SlackAnswerErrorStage = { reason: 'answer_lookup_failed' }
  try {
    const result = await run(stage)
    if (reportRefusals && result?.outcome === 'refused' && result.reason) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closed refusal reason.
      const refusal = result.reason as SlackQuestionCardAnswerFailureReason
      reportSlackQuestionCardAnswerFailed(refusal, deliveryId)
    }
    return result
  } catch (error) {
    if (stage.reason !== 'done') {
      reportSlackQuestionCardAnswerFailed(stage.reason, deliveryId)
    }
    throw error
  }
}
