// Non-throwing desktop telemetry helpers for bot switches, Slack question cards, and bot cleanup.
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import type * as S from '../../shared/telemetry/schemas/telemetry-bot-outcome-schemas'
import { isTelemetryEnabled, track } from './client'
import { hasBotOutcomeSessionBudget, registerEventSamplingSessionReset } from './event-sampling'

type SwFail = S.BotAgentSwitchFailureReason
type PostFail = S.SlackQuestionCardPostFailureReason
type AnsFail = S.SlackQuestionCardAnswerFailureReason
type ClnFail = S.BotWorkspaceCleanupFailureReason
type TBy = { by: string; phone?: string }
type CBy = { via?: string; by?: { kind: string } }
type SwRec = { provider: string; location: { workspaceId: string } }
type SwTgt = { provider: string; source?: string; typedBy?: TBy; changedBy?: CBy }
type IsBot = ((id: string) => boolean) | undefined
type OutName = 'bot_agent_switch' | 'slack_question_card' | 'bot_workspace_cleanup_run'
export type BotAgentSwitchStageEvent = { kind: 'requested' } | { kind: 'failed'; reason: SwFail }
export type SlackAnswerErrorStage = { reason: 'answer_lookup_failed' | 'answer_write_failed' }
export type BotCleanupResultRow = {
  ref: { executionHostId?: string; worktreeId: string }
  reason: string
  outcome: { outcome: string; keepCause?: string; keptOnRecheck?: boolean }
}
export type SlackQuestionCardPostPass = ReturnType<typeof createSlackQuestionCardPostPass>

const MAX = 65_535
const seenPosts = new Set<string>()
const seenRefusals = new Set<string>()
const cleanupStages = new WeakMap<object, ClnFail>()
registerEventSamplingSessionReset(() => (seenPosts.clear(), seenRefusals.clear()))

const clamp = (n: number) => (!Number.isFinite(n) || n <= 0 ? 0 : Math.min(MAX, Math.floor(n)))
const claim = (s: Set<string>, k: string) =>
  s.has(k) ? false : (s.size >= 500 && s.delete(s.values().next().value!), s.add(k), true)
export const tagCleanupFailure = <T extends object>(o: T, s: ClnFail): T => (
  cleanupStages.set(o, s),
  o
)
function emit<N extends OutName>(name: N, props: EventProps<N>): boolean {
  try {
    return isTelemetryEnabled() && hasBotOutcomeSessionBudget(name) ? track(name, props) : false
  } catch {
    return false
  }
}
function sumReasons<R extends string>(m: ReadonlyMap<R, number>, fb: R) {
  const e = [...m.entries()].filter(([, n]) => n > 0)
  const counts = e.length > 1 ? Object.fromEntries(e.map(([r, c]) => [`${r}_count`, clamp(c)])) : {}
  return e.length <= 1 ? { reason: e[0]?.[0] ?? fb } : { reason: 'multiple' as const, ...counts }
}
const emitSw = (s: 'settings' | 'bot_set' | 'composer', o: S.BotAgentSwitchOrigin, r?: SwFail) =>
  emit(
    'bot_agent_switch',
    r
      ? { surface: s, origin: o, result: 'failed', reason: r }
      : { surface: s, origin: o, result: 'success' }
  )
export const reportBotAgentSwitch = (p: EventProps<'bot_agent_switch'>) =>
  emit('bot_agent_switch', p)
const CAT_MAP: Record<string, SwFail> = { cliMissing: 'cli_missing', notSignedIn: 'signed_out' }
export const catalogSwitchFailureReason = (waitExpired?: boolean, u?: string): SwFail =>
  waitExpired
    ? 'catalog_timeout'
    : u === 'agentCommandNotRunnable'
      ? 'command_unrunnable'
      : (CAT_MAP[u ?? ''] ?? 'catalog_unavailable')
export function createSwitchStageGuard(onStage?: (s: BotAgentSwitchStageEvent) => void) {
  const fail = (ok: boolean, reason: SwFail) => void (ok && onStage?.({ kind: 'failed', reason }))
  const run = <T>(ok: boolean, reason: SwFail, fn: () => T): T => {
    try {
      return fn()
    } catch (e) {
      fail(ok, reason)
      throw e
    }
  }
  return { fail, run }
}
type UpdateCtx = { clientKind?: string; caller?: { kind?: string }; pairedDeviceId?: string }
export function createBotUpdateSwitchTracker(
  surface: 'settings' | 'bot_set',
  isAgent: boolean,
  ctx: UpdateCtx
) {
  const k = ctx.caller?.kind
  const paired = k === 'paired-device' || Boolean(ctx.pairedDeviceId?.trim())
  const origin: S.BotAgentSwitchOrigin =
    (isAgent && 'cli') ||
    (ctx.clientKind === 'mobile' && 'mobile') ||
    (k === 'desktop' && 'desktop') ||
    (paired && 'paired') ||
    'unattributed'
  let [requested, reason]: [boolean, SwFail | undefined] = [false, undefined]
  return {
    onStage: (s: BotAgentSwitchStageEvent) =>
      void ((requested = true), s.kind === 'failed' && (reason = s.reason)),
    onFail: (e: unknown): never => {
      void (requested && emitSw(surface, origin, reason ?? 'save_failed'))
      throw e
    },
    onSynced: (st: 'synced' | 'host_unavailable' | 'superseded' | 'failed') => {
      const f: SwFail = st === 'host_unavailable' ? 'host_unavailable' : 'launch_sync_failed'
      void (st !== 'superseded' && emitSw(surface, origin, st === 'synced' ? undefined : f))
    }
  }
}
export const composerBotSwitchOrigin = (t?: TBy, c?: CBy): S.BotAgentSwitchOrigin =>
  (t?.by === 'host' && 'desktop') ||
  ((t?.by === 'agent' || (!t && c?.via === 'cli')) && 'cli') ||
  (t?.by === 'device' && (t.phone?.trim() ? 'mobile' : 'paired')) ||
  (c?.by?.kind === 'device' && 'paired') ||
  (c?.via === 'composer' && 'desktop') ||
  'unattributed'
export function reportBotComposerSwitchCommit(
  isBot: IsBot,
  rec: SwRec,
  tgt: SwTgt,
  typedBy?: TBy,
  reason?: 'provider_commit_failed' | 'home_sync_failed'
) {
  const ok = tgt.source !== 'default-follow' && rec.provider !== tgt.provider
  const origin = composerBotSwitchOrigin(typedBy ?? tgt.typedBy, tgt.changedBy)
  void (ok && isBot?.(rec.location.workspaceId) && emitSw('composer', origin, reason))
}
export const onBotComposerSwitchError =
  (isBot: IsBot, r: SwRec, t: SwTgt) =>
  (e: unknown): never => {
    reportBotComposerSwitchCommit(isBot, r, t, undefined, 'provider_commit_failed')
    throw e
  }
const Q_MAP: Record<string, SwFail> = { unavailable: 'agent_unavailable', noAccount: 'no_account' }
export function reportBotComposerSwitchRefusal(
  isBot: IsBot,
  rec: { location: { workspaceId: string } },
  changedBy: CBy | undefined,
  cause: string | undefined
) {
  const r: SwFail =
    cause === 'approvals' ? 'approvals' : (Q_MAP[cause ?? ''] ?? 'target_lookup_failed')
  const origin = composerBotSwitchOrigin(undefined, changedBy)
  void (isBot?.(rec.location.workspaceId) && emitSw('composer', origin, r))
}
const HTTP_1: Record<number, PostFail> = { 400: 'invalid_request', 403: 'forbidden' }
const HTTP_2: Record<number, PostFail> = { 404: 'endpoint_missing', 413: 'too_large' }
const HTTP_3: Record<number, PostFail> = { 422: 'invalid_request', 429: 'rate_limited' }
export const slackPostFailureReasonForHttpStatus = (s: number | null): PostFail =>
  s === null
    ? 'network'
    : (HTTP_1[s] ?? HTTP_2[s] ?? HTTP_3[s] ?? (s >= 500 ? 'service_error' : 'request_rejected'))
const emitSlack = (s: Set<string>, k: string, p: EventProps<'slack_question_card'>) =>
  isTelemetryEnabled() && hasBotOutcomeSessionBudget('slack_question_card') && claim(s, k)
    ? emit('slack_question_card', p)
    : false
export function createSlackQuestionCardPostPass() {
  const on = isTelemetryEnabled() && hasBotOutcomeSessionBudget('slack_question_card')
  let [posted, failed] = [0, 0]
  const reasons = new Map<PostFail, number>()
  const take = (k: string) => on && isTelemetryEnabled() && claim(seenPosts, k)
  return {
    notePosted: (k: string) => void (take(k) && (posted += 1)),
    failIf: (ok: boolean, k: string, r: PostFail) =>
      void (ok && take(k) && ((failed += 1), reasons.set(r, (reasons.get(r) ?? 0) + 1))),
    flush: (active = true) => {
      const [pc, fc] = [clamp(posted), clamp(failed)]
      if (!on || !active || (!pc && !fc)) {
        return false
      }
      const result: 'posted' | 'failed' | 'partial' = !fc ? 'posted' : !pc ? 'failed' : 'partial'
      const extra = fc > 0 ? sumReasons(reasons, 'drain_failed') : {}
      const body = { operation: 'post' as const, result, posted_count: pc, failed_count: fc }
      return emit('slack_question_card', { ...body, ...extra })
    }
  }
}
type ConfirmRes = 'posted' | 'failed' | 'queued_unconfirmed'
type ConfirmFail = PostFail | S.SlackQuestionCardUnconfirmedReason
export function reportSlackQuestionCardConfirm(rKey: string, result: ConfirmRes, r?: ConfirmFail) {
  const [posted_count, failed_count] = [+(result === 'posted'), +(result === 'failed')]
  const body = { operation: 'post' as const, result, posted_count, failed_count }
  return emitSlack(seenPosts, rKey, r ? { ...body, reason: r } : body)
}
export const reportSlackQuestionCardAnswered = () =>
  emit('slack_question_card', { operation: 'answer', result: 'answered' })
export const reportSlackQuestionCardAnswerFailed = (reason: AnsFail, deliveryId: string) =>
  emitSlack(seenRefusals, deliveryId, { operation: 'answer', result: 'failed', reason })
export const askPressRefuser =
  (deliveryId: string) =>
  <R extends 'prompt_unsupported' | 'prompt_not_pending'>(reason: R, cause: AnsFail) => (
    reportSlackQuestionCardAnswerFailed(cause, deliveryId),
    { outcome: 'refused' as const, reason }
  )
type AnsRes = { outcome?: string; reason?: string } | null
export async function runSlackAnswerWithTelemetry<T extends AnsRes>(
  deliveryId: string,
  fn: (stage: SlackAnswerErrorStage) => Promise<T>,
  reportRefusal = false
): Promise<T> {
  const stage: SlackAnswerErrorStage = { reason: 'answer_lookup_failed' }
  try {
    const res = await fn(stage)
    if (reportRefusal && res?.outcome === 'refused' && res.reason) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closed refusal reason.
      reportSlackQuestionCardAnswerFailed(res.reason as AnsFail, deliveryId)
    }
    return res
  } catch (error) {
    reportSlackQuestionCardAnswerFailed(stage.reason, deliveryId)
    throw error
  }
}
export function createBotWorkspaceCleanupTracker() {
  let lastHeld: string | null = null
  return (
    trigger: string,
    only: unknown,
    removals: readonly { reason: string }[],
    results: readonly BotCleanupResultRow[],
    failedPass: boolean,
    stopped: boolean
  ) => {
    if (only || (trigger !== 'startup' && trigger !== 'hourly')) {
      return
    }
    const candidates = removals.filter((r) => r.reason === 'bot-workspace').length
    if (!candidates) {
      return void (lastHeld = null)
    }
    const c = { removed: 0, archived: 0, kept: 0, failed: 0 }
    const reasons = new Map<ClnFail, number>()
    const kept: string[] = []
    const add = (r: ClnFail, n = 1) => reasons.set(r, (reasons.get(r) ?? 0) + n)
    for (const { ref, reason, outcome: o } of results) {
      if (reason !== 'bot-workspace') {
        continue
      }
      const k =
        o.outcome === 'removed' || o.outcome === 'archived' || o.outcome === 'kept'
          ? o.outcome
          : 'failed'
      c[k] += 1
      const kk = `${ref.executionHostId ?? ''}\0${ref.worktreeId}\0${o.keepCause ?? ''}\0${+!!o.keptOnRecheck}`
      void (k === 'kept'
        ? kept.push(kk)
        : k === 'failed' && add(cleanupStages.get(o) ?? 'removal_failed'))
    }
    const base = c.removed + c.archived + c.kept + c.failed
    const left = failedPass && !stopped ? Math.max(0, candidates - base) : 0
    void (left > 0 && ((c.failed += left), add('pass_failed', left)))
    const [done, settled] = [c.removed + c.archived, base + left]
    const total = clamp(stopped ? settled : candidates)
    const heldKey = !done && !c.failed && c.kept > 0 ? kept.sort().join('\n') : null
    if (!total || !settled || (heldKey !== null && heldKey === lastHeld)) {
      return
    }
    lastHeld = heldKey
    const result = c.failed > 0 ? (done > 0 ? 'partial' : 'failed') : done > 0 ? 'success' : 'held'
    const extra = c.failed > 0 ? sumReasons(reasons, 'removal_failed') : {}
    emit('bot_workspace_cleanup_run', {
      trigger,
      result,
      candidates: total,
      removed: clamp(c.removed),
      archived: clamp(c.archived),
      kept: clamp(c.kept),
      failed: clamp(c.failed),
      ...extra
    })
  }
}
