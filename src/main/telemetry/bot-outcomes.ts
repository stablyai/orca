// Non-throwing desktop telemetry helpers for bot switches and Slack question cards.
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import type * as S from '../../shared/telemetry/schemas/telemetry-bot-outcome-schemas'
import { isTelemetryEnabled, track } from './client'
import * as es from './event-sampling'

export type BotAgentSwitchFailure = S.BotAgentSwitchFailureReason
type SwF = BotAgentSwitchFailure
type PostF = S.SlackQuestionCardPostFailureReason
type AnsF = S.SlackQuestionCardAnswerFailureReason
type TBy = { by: string; phone?: string; own?: boolean }
type CBy = { via?: string; by?: { kind: string } }
type StTgt = { agent?: string; changedBy?: CBy }
type SwRec = { sessionId: string; provider: string; location: { workspaceId: string } }
type SwTgt = { provider: string; source?: string; typedBy?: TBy; changedBy?: CBy }
type OutN = 'bot_agent_switch' | 'slack_question_card' | 'bot_workspace_cleanup_run'
export type BotOwnerHomeSwitchCheck<R = SwRec> = (r: R, t: string, tb?: TBy) => boolean
type Hook<R = SwRec> = { isOwnerHomeSwitch?: BotOwnerHomeSwitchCheck<R> } | undefined
export type BotAgentSwitchStageEvent = { kind: 'requested' } | { kind: 'failed'; reason: SwF }
type AnsSt = 'answer_lookup_failed' | 'answer_write_failed' | 'done'
export type SlackAnswerErrorStage = { reason: AnsSt }
export type SlackQuestionCardPostPass = ReturnType<typeof createSlackQuestionCardPostPass>

const [seenPosts, seenRefusals] = [new Set<string>(), new Set<string>()]
const committedSw = new WeakSet<object>()
es.registerEventSamplingSessionReset(() => (seenPosts.clear(), seenRefusals.clear()))
export const clamp = (n: number) => (Number.isFinite(n) && n > 0 ? Math.min(65_535, n | 0) : 0)
const safe = (fn: () => boolean) => {
  try {
    return fn()
  } catch {
    return false
  }
}
export const canEmit = (n: OutN) =>
  safe(() => isTelemetryEnabled() && es.hasBotOutcomeSessionBudget(n))
export const emit = <N extends OutN>(n: N, p: EventProps<N>) =>
  safe(() => canEmit(n) && track(n, p))
const remember = (s: Set<string>, k: string) => {
  if (s.size >= 500 && !s.has(k)) {
    s.delete(s.values().next().value!)
  }
  s.add(k)
}
export function sumReasons<R extends string>(m: ReadonlyMap<R, number>, fb: R) {
  const e = [...m.entries()].filter(([, n]) => n > 0)
  const cs = e.length > 1 ? Object.fromEntries(e.map(([r, c]) => [`${r}_count`, clamp(c)])) : {}
  return e.length <= 1 ? { reason: e[0]?.[0] ?? fb } : { reason: 'multiple' as const, ...cs }
}
const emitSw = (sf: 'settings' | 'bot_set' | 'composer', o: S.BotAgentSwitchOrigin, r?: SwF) => {
  const v = r ? { result: 'failed' as const, reason: r } : { result: 'success' as const }
  return emit('bot_agent_switch', { surface: sf, origin: o, ...v })
}
const CAT: Record<string, SwF> = { cliMissing: 'cli_missing', notSignedIn: 'signed_out' }
export const catalogSwitchFailureReason = (w?: boolean, u?: string): SwF => {
  const m = u === 'agentCommandNotRunnable' ? 'command_unrunnable' : CAT[u ?? '']
  return w ? 'catalog_timeout' : (m ?? 'catalog_unavailable')
}
const SYNC_F = { host_unavailable: 'host_unavailable', failed: 'launch_sync_failed' } as const
type UCx = { clientKind?: string; caller?: { kind?: string }; pairedDeviceId?: string }
export function createBotUpdateSwitchTracker(sf: 'settings' | 'bot_set', ag: boolean, cx: UCx) {
  const k = cx.caller?.kind
  const o: S.BotAgentSwitchOrigin =
    (ag && 'cli') ||
    (cx.clientKind === 'mobile' && 'mobile') ||
    (k === 'desktop' && 'desktop') ||
    ((k === 'paired-device' || Boolean(cx.pairedDeviceId?.trim())) && 'paired') ||
    'unattributed'
  let [req, rsn]: [boolean, SwF | undefined] = [false, undefined]
  return {
    onStage: (s: BotAgentSwitchStageEvent) => {
      ;[req, rsn] = [true, s.kind === 'failed' ? (rsn ?? s.reason) : rsn]
    },
    onFail: (e: unknown): never => {
      if (req) {
        const inv = e instanceof Error && e.name === 'InvalidArgumentError'
        emitSw(sf, o, rsn ?? (inv ? 'invalid_setup' : 'save_failed'))
      }
      throw e
    },
    onSynced: (st: 'synced' | 'host_unavailable' | 'superseded' | 'failed') => {
      if (st !== 'superseded') {
        emitSw(sf, o, st === 'synced' ? undefined : SYNC_F[st])
      }
    }
  }
}
export const composerBotSwitchOrigin = (t?: TBy, c?: CBy): S.BotAgentSwitchOrigin =>
  ((t?.by === 'host' || (!t && c?.via === 'composer')) && 'desktop') ||
  ((t?.by === 'agent' || (!t && c?.via === 'cli')) && 'cli') ||
  (t?.by === 'device' && (t.phone?.trim() ? 'mobile' : 'paired')) ||
  (c?.by?.kind === 'device' && 'paired') ||
  'unattributed'
const isOwner = <R>(h: Hook<R>, r: R, t: string, tb?: TBy) =>
  Boolean(h?.isOwnerHomeSwitch && safe(() => h.isOwnerHomeSwitch!(r, t, tb)))
const isExt = (s?: { changedBy?: CBy }) =>
  s?.changedBy?.via === 'settings' || s?.changedBy?.via === 'cli'
export const markBotComposerSwitchCommitted = (rec: object) => void committedSw.add(rec)
type COpts = { tb?: TBy; conn?: boolean; fail?: 'provider_commit_failed' | 'home_sync_failed' }
export const reportBotComposerSwitchCommit = <R extends SwRec>(
  h: Hook<R>,
  r: R,
  t: SwTgt,
  o?: COpts
) => {
  const eff = o?.tb ?? t.typedBy
  const ok = !o?.conn && t.source !== 'default-follow' && r.provider !== t.provider
  const go = ok && canEmit('bot_agent_switch') && isOwner(h, r, t.provider, eff)
  return go && emitSw('composer', composerBotSwitchOrigin(eff, t.changedBy), o?.fail)
}
export const onBotComposerSwitchError =
  <R extends SwRec>(d: { onProviderSwitched?: Hook<R> }, r: R, t: SwTgt) =>
  (e: unknown): never => {
    if (!committedSw.has(r)) {
      reportBotComposerSwitchCommit(d.onProviderSwitched, r, t, { fail: 'provider_commit_failed' })
    }
    throw e
  }
const Q_MAP: Record<string, SwF> = { unavailable: 'agent_unavailable', noAccount: 'no_account' }
type RRec = { stagedTargetSelection?: StTgt }
type RBody = () => Promise<{ kind: string; origin?: string; typedBy?: TBy } | null | undefined>
type ROpts = { exp?: string | StTgt | null; cb?: CBy; cause?: string; tb?: TBy; read?: RBody }
export const reportBotComposerSwitchRefusal = async <R extends RRec>(
  h: Hook<R>,
  r: R,
  t: string,
  o: ROpts
) => {
  const meta = o.exp && typeof o.exp === 'object' ? o.exp : undefined
  const skip = 'exp' in o && (!o.exp || isExt(meta))
  if (skip || !canEmit('bot_agent_switch') || !isOwner(h, r, t, o.tb)) {
    return false
  }
  const sub = o.read ? await o.read().catch(() => undefined) : undefined
  if (sub?.kind === 'message' && sub.origin === 'connector') {
    return false
  }
  const st = r.stagedTargetSelection
  const cb =
    o.cb ?? meta?.changedBy ?? (st && !isExt(st) && st.agent === t ? st.changedBy : undefined)
  const eff = o.tb ?? (sub?.kind === 'message' ? sub.typedBy : undefined)
  const rsn =
    o.cause === 'approvals' ? 'approvals' : (Q_MAP[o.cause ?? ''] ?? 'target_lookup_failed')
  const ok = eff === o.tb || isOwner(h, r, t, eff)
  return ok && emitSw('composer', composerBotSwitchOrigin(eff, cb), rsn)
}
const HTTP_1: Record<number, PostF> = { 400: 'invalid_request', 403: 'forbidden' }
const HTTP_2: Record<number, PostF> = { 401: 'unauthorized', 404: 'endpoint_missing' }
const HTTP_3: Record<number, PostF> = {
  413: 'too_large',
  422: 'invalid_request',
  429: 'rate_limited'
}
export const slackPostFailureReasonForHttpStatus = (s: number | null): PostF => {
  const m = s === null ? 'network' : (HTTP_1[s] ?? HTTP_2[s] ?? HTTP_3[s])
  return m ?? (s! >= 500 ? 'service_error' : 'request_rejected')
}
const emitSlack = (s: Set<string>, k: string, p: EventProps<'slack_question_card'>) => {
  const ok = canEmit('slack_question_card') && !s.has(k) && emit('slack_question_card', p)
  if (ok) {
    remember(s, k)
  }
  return ok
}
export function createSlackQuestionCardPostPass(isActive: () => boolean = () => true) {
  const on = canEmit('slack_question_card')
  let [posted, failed] = [0, 0]
  const [reasons, staged] = [new Map<PostF, number>(), new Set<string>()]
  const take = (k: string) => {
    const ok =
      on && safe(isTelemetryEnabled) && safe(isActive) && !seenPosts.has(k) && !staged.has(k)
    if (ok) {
      staged.add(k)
    }
    return ok
  }
  return {
    notePosted: (k: string) => (posted += +take(k)),
    failIf: (ok: boolean, k: string, r: PostF) => {
      if (ok && take(k)) {
        failed += 1
        reasons.set(r, (reasons.get(r) ?? 0) + 1)
      }
    },
    flush: (active = true) => {
      const [pc, fc] = [clamp(posted), clamp(failed)]
      const res: 'posted' | 'failed' | 'partial' = !fc ? 'posted' : !pc ? 'failed' : 'partial'
      const ex = fc > 0 ? sumReasons(reasons, 'drain_failed') : {}
      const b = { operation: 'post' as const, result: res, posted_count: pc, failed_count: fc }
      const go = on && active && safe(isActive) && (pc > 0 || fc > 0)
      const q = go && emit('slack_question_card', { ...b, ...ex })
      if (q) {
        staged.forEach((k) => remember(seenPosts, k))
      }
      return (([posted, failed] = [0, 0]), reasons.clear(), staged.clear(), q)
    }
  }
}
type CRes = 'posted' | 'failed' | 'queued_unconfirmed'
type CFail = PostF | S.SlackQuestionCardUnconfirmedReason
export function reportSlackQuestionCardConfirm(rKey: string, result: CRes, r?: CFail) {
  const [posted_count, failed_count] = [+(result === 'posted'), +(result === 'failed')]
  const b = { operation: 'post' as const, result, posted_count, failed_count }
  return emitSlack(seenPosts, rKey, r ? { ...b, reason: r } : b)
}
export const reportSlackQuestionCardAnswered = () =>
  emit('slack_question_card', { operation: 'answer', result: 'answered' })
export const reportSlackQuestionCardAnswerFailed = (reason: AnsF, deliveryId: string) =>
  emitSlack(seenRefusals, deliveryId, { operation: 'answer', result: 'failed', reason })
export const askPressRefuser =
  (id: string) =>
  <R extends 'prompt_unsupported' | 'prompt_not_pending'>(reason: R, cause: AnsF) => (
    reportSlackQuestionCardAnswerFailed(cause, id),
    { outcome: 'refused' as const, reason }
  )
type AnsRes = { outcome?: string; reason?: string } | null
export async function runSlackAnswerWithTelemetry<T extends AnsRes>(
  id: string,
  fn: (s: SlackAnswerErrorStage) => Promise<T>,
  ref = false
): Promise<T> {
  const stage: SlackAnswerErrorStage = { reason: 'answer_lookup_failed' }
  try {
    const res = await fn(stage)
    if (ref && res?.outcome === 'refused' && res.reason) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closed refusal reason.
      reportSlackQuestionCardAnswerFailed(res.reason as AnsF, id)
    }
    return res
  } catch (error) {
    if (stage.reason !== 'done') {
      reportSlackQuestionCardAnswerFailed(stage.reason, id)
    }
    throw error
  }
}
