// Evidence capture, authority checks, sole-owner stop-row proof, and commit for pending gone-run repairs.
import { isDeepStrictEqual } from 'node:util'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { agentJournalItemKey as itemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem as isRoot } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import * as jt from '../../../../shared/agent-session/journal/agent-session-journal-types'
import * as turnRec from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isStructuredAgentSessionCommandTurnId as isCmdTurn } from '../../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import { currentPlacement } from '../../../provider-relay/provider-relay-placed-records'
import * as stopEnd from '../../agent-session-journal/context-epochs/journal-stop-turn-end'
import type { AgentSessionJournal as Journal } from '../../agent-session-journal/store/journal-store'
import { isOwnerObservationAtRest } from '../host/structured-agent-session-at-rest-history-refresh'
import type * as HostTypes from '../host/structured-agent-session-host-types'
import { heldStructuredAgentSessionWorkAuthority as heldWork } from '../observations/structured-agent-session-host-current-work'
import { structuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import { isPermanentJournalFailure } from '../recovery/structured-agent-session-recovery-retry'
import { settleStaleStructuredAgentSessionState } from '../termination/structured-agent-session-stale-state-settlement'
import { staleStopRow } from '../termination/structured-agent-session-stale-stop-row'
import { turnVerdictFromDeathEvidence as deathVerdict } from '../termination/structured-agent-session-stale-turn-verdict'

type Store = HostTypes.StructuredAgentSessionHostDeps['store']
type View = NonNullable<ReturnType<Store['getConversation']>>
type Rep = ReturnType<Store['replacedRuntime']>
type Sess = HostTypes.StructuredAgentSessionHostSession
type Item = jt.AgentJournalRenderItem
export type GoneRunUsageLimitProof =
  | { kind: 'no-match' | 'unavailable' }
  | {
      kind: 'usage-limit'
      completedAt: number
      durationMs?: number
      statusItemId: string
      statusBody: jt.AgentJournalStatusItem
      settlementId: string
    }
export type StructuredAgentSessionPendingGoneRunProofInput = {
  record: View
  rootItemId: string
  turnId: string
  userItemId?: string
  began: number
  reads: Pick<Journal['reads'], 'claudeHistoryPrompts' | 'canonicalItemIds'>
  assertCurrent?: () => void
  signal?: AbortSignal
}
export type PendingGoneRunRepairEvidence = NonNullable<
  Awaited<ReturnType<typeof settleStaleAndCapturePendingRepair>>
>
type Ev = PendingGoneRunRepairEvidence
export type PendingGoneRunCommitCtx = {
  store: Pick<Store, 'getConversation' | 'replacedRuntime'>
  sessions: ReadonlyMap<string, Sess>
  j: Journal
  r: View
  adopted?: Sess
  check: () => void
  signal: AbortSignal
}
const authKey = (r: View, rep?: Rep) => {
  const h = activeProviderContext(r).head?.handle ?? null
  return JSON.stringify([r.currentFence, r.provider, h, currentPlacement(r) ?? null, rep ?? null])
}
export const authorityMatchesPendingRepair = (r: View, ev: Ev, rep?: Rep) => {
  const ph = r.rewind?.phase
  const ok = authKey(r, rep) === ev.authorityKey && ph !== 'prepared' && ph !== 'provider-succeeded'
  return ok && isOwnerObservationAtRest(r.ownerObservation)
}
export async function settleStaleAndCapturePendingRepair(
  r: View,
  j: Journal,
  rep: Rep,
  cap?: Item
) {
  const opts = {
    sessionId: r.sessionId,
    deathEvidence: r.ownerObservation.deathEvidence ?? null,
    replaced: rep,
    failureTextContext: structuredAgentSessionFailureWordsContext(r)
  }
  const before = j.cursor()
  const a = { ...opts, journal: j, fence: r.currentFence, acquisitionGeneration: null }
  const count = await settleStaleStructuredAgentSessionState(a)
  const t = cap && isRoot(cap) ? turnRec.readAgentJournalTurn(cap.body) : null
  if (!cap || t?.state !== 'running' || isCmdTurn(t.turnId) || count <= 0) {
    return undefined
  }
  const settle = { before, after: j.cursor(), count, opts }
  const began = Math.max(t.requestedAt ?? 0, t.startedAt ?? 0)
  const { turnId, userItemId } = t
  const id = { sessionId: r.sessionId, epoch: j.physicalCursor().epoch, rootItemId: cap.itemId }
  return { ...id, turnId, userItemId, began, authorityKey: authKey(r, rep), settle }
}
export async function readPendingGoneRunTurnStatus(j: Journal, ev: Ev) {
  const item = j.physicalCursor().epoch === ev.epoch ? await j.reads.item(ev.rootItemId) : null
  const t = item && isRoot(item) ? turnRec.readAgentJournalTurn(item.body) : null
  if (!item || !t || t.turnId !== ev.turnId || t.userItemId !== ev.userItemId) {
    return { kind: 'cancel' as const }
  }
  const st = await j.reads.terminalUsageLimitStatus(item.itemId)
  const stale = (t.state === 'interrupted' || t.state === 'unverifiable') && !t.outcome
  if (t.state === 'completed' && t.outcome === 'failure' && st) {
    return { kind: 'committed' as const }
  }
  return stale
    ? { kind: 'eligible' as const, item, turn: t, hasStatus: Boolean(st) }
    : { kind: 'cancel' as const }
}
const stopCancels = (s: stopEnd.JournalLatestStop | null, ev: Ev) => {
  const p = Boolean(s && stopEnd.stopIsAPersons(s.event.reason))
  const after = s && s.sequence > ev.settle.after.sequence
  const hit =
    s && (s.settle?.settling || s.settle?.turnId === ev.turnId || s.event.turnId === ev.turnId)
  return Boolean(after ? p || s.event.reason === 'context-clear' : p && hit)
}
async function soleStopRow(ctx: PendingGoneRunCommitCtx, ev: Ev, item: Item, f?: number) {
  const { before, after, count, opts } = ev.settle
  const { deathEvidence: d, replaced: r } = opts
  const byD = Boolean(d && deathVerdict(d, f).state === 'interrupted')
  const byR = Boolean(!byD && r && !r.kept && f !== undefined && f <= r.fence)
  const cut = byD ? ({ by: 'death' } as const) : ({ by: 'replaced', fence: f! } as const)
  const exp = byD || byR ? staleStopRow(opts, [item], () => cut) : null
  const limit = after.sequence - before.sequence
  if (!exp || limit <= 0 || after.epoch !== before.epoch || count < 2 || count > 64) {
    return null
  }
  const req = { direction: 'after' as const, cursor: before, scope: 'every-agent' as const, limit }
  const { result } = await ctx.j.history(req, undefined, ctx.signal)
  const pg = result.ok ? result.page : null
  const seqOk = pg && pg.window.nextCursor.sequence === after.sequence && !pg.removedItemIds.length
  if (!seqOk || pg.items.length !== count) {
    return null
  }
  const sid = itemKey(exp.identity)
  const rid = ev.rootItemId
  const row = pg.items.find((i) => i.itemId === sid)
  const inR = (i: Item) => i.turnScope?.kind === 'turn' && i.turnScope.turnItemId === rid
  const ok = (i: Item) =>
    i.itemId === sid || i.itemId === rid || (isRoot(i) && i.body.kind !== 'turn' && inR(i))
  const eq = row?.revision === 1 && inR(row) && isDeepStrictEqual(row.body, exp.body)
  return eq && pg.items.some((i) => i.itemId === rid) && pg.items.every(ok) ? sid : null
}
export async function executePendingGoneRunCommit(
  ctx: PendingGoneRunCommitCtx,
  ev: Ev,
  proof: Extract<GoneRunUsageLimitProof, { kind: 'usage-limit' }>
): Promise<'committed' | 'cancel' | 'uncertain'> {
  const { store, sessions, j, r, adopted, check, signal } = ctx
  const stop = j.physicalCursor().epoch === ev.epoch ? await j.reads.latestStop() : null
  check()
  if (j.physicalCursor().epoch !== ev.epoch || stopCancels(stop, ev)) {
    return 'cancel'
  }
  const base = heldWork(store, r.sessionId, j, adopted)
  const authority = { ...base, reopenFloor: j.reopenFloor(), stopRevision: 0, stop }
  const q = { start: 0, firstInputSubmissionKey: null, includeLatestRequestTurnId: true as const }
  const obs = await j.reads.observer({ authority, ...q }, { signal })
  check()
  const wc = j.queuedMessages.waitingCount()
  const wait =
    wc !== undefined ? wc > 0 : (await j.queuedMessages.list()).some((c) => c.state === 'waiting')
  check()
  const { work: w } = obs
  const ca = w.commandAdmission
  const b1 = w.activeTurn || w.owesAnySend || wait || ca.promptPending || ca.owesSend
  const b2 =
    w.owedEnteredSubmissions.length || w.owedSendingSubmissions.length || ca.handoverOwesSend
  const bad = obs.physicalCursor.epoch !== ev.epoch || obs.latestRequestTurnItemId !== ev.rootItemId
  const st =
    bad || b1 || b2 ? ({ kind: 'cancel' } as const) : await readPendingGoneRunTurnStatus(j, ev)
  check()
  if (st.kind !== 'eligible') {
    return st.kind === 'committed' ? 'committed' : 'cancel'
  }
  const ownerFence = await j.reads.itemFence(st.item.itemId)
  check()
  const stopRow = await soleStopRow(ctx, ev, st.item, ownerFence)
  check()
  if (adopted && sessions.get(r.sessionId) !== adopted) {
    throw new Error('session-handle-replaced')
  }
  const { outcome: _o, completedAt: _c, durationMs: _d, ...kept } = st.turn
  const at = Math.max(proof.completedAt, st.turn.requestedAt ?? 0, st.turn.startedAt ?? 0)
  const id = st.item.itemId
  const t = { ...kept, state: 'completed' as const, outcome: 'failure' as const, completedAt: at }
  const body = turnRec.agentJournalTurnBody({ ...t, durationMs: proof.durationMs })
  const mutations: Parameters<Journal['appendLifecycleBatch']>[0]['mutations'][number][] = [
    { kind: 'item', itemId: id, body, turnScope: jt.AGENT_JOURNAL_THREAD_SCOPE }
  ]
  if (!st.hasStatus) {
    const turnScope = { kind: 'turn' as const, turnItemId: id }
    const m = { kind: 'item' as const, itemId: proof.statusItemId, body: proof.statusBody }
    mutations.unshift({ ...m, turnScope, observedAt: at, ownerFence })
  }
  if (stopRow) {
    mutations.push({ kind: 'tombstone', itemId: stopRow })
  }
  try {
    const batch = { settlementId: proof.settlementId, fence: r.currentFence, mutations }
    await j.appendLifecycleBatch(batch)
    return 'committed'
  } catch (error) {
    const perm = isPermanentJournalFailure(error)
    const done =
      !perm && (await readPendingGoneRunTurnStatus(j, ev).catch(() => null))?.kind === 'committed'
    return perm ? 'cancel' : done ? 'committed' : 'uncertain'
  }
}
