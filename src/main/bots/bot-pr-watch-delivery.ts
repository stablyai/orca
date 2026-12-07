// Serialized PR-watch delivery admission, item revalidation, crash-safe persistence, and wake dispatch.
import { gitHubMembersOf, type Bot } from '../../shared/bot-types'
import * as aep from '../automations/automation-event-prompt'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotRunFields } from './bot-run-message-body'
import * as gh from './bot-pr-watch-github'
import * as pol from './bot-pr-watch-policy'
import * as tr from './bot-pr-watch-triggers'
export type BotPrWatchStoreHandle = Pick<
  BotItemsRemote,
  'prWatchByPr' | 'prWatchArm' | 'prWatchUpdate' | 'prWatchMarkTerminal' | 'prWatchSync'
>
export type BotPrWatchDeliveryDeps = {
  settings: () => pol.BotPrWatchSettings
  githubCache: () => { pr: gh.PrCacheRecord }
  wakeBot: (bot: Bot, chatId: string, text: string, run: BotRunFields) => Promise<void>
  handOffItem: (itemUid: string, message: string) => Promise<void>
  wakeRetryDelaysMs?: readonly number[]
}
export type BotPrWatchDeliveryChange = {
  updated?: tr.BotPrWatchRecord
  terminalPr?: string
  clearMetaPr?: string
}
export type BotPrWatchDeliveryCtx = {
  store: BotPrWatchStoreHandle
  botId: string
  pr: string
  eventKind: tr.BotPrWatchEventKind
  event: gh.BotPrWatchEventPayload
  externalId?: string
  now: number
  signal: AbortSignal
  isWatchActive: (itemUid: string) => boolean
  flushIfPending: () => Promise<void> | null
  hasPendingItem: (uid: string) => boolean
  snapshot: () => { eligible: ReadonlyMap<string, Bot>; hasExplicit: boolean }
  fetchMeta: ReturnType<typeof gh.createBotPrWatchMetaCache>['fetch']
  onChanged: (out: BotPrWatchDeliveryChange) => void
}
const warn = (err: unknown) => console.warn('[bots] pr-watch delivery error', err),
  RB = ['itemUid', 'chatId', 'ownerEventId', 'scannedEventId', 'humanAt'] as const,
  rollback = ({ botId: _b, prSubject: _p, createdAt: _c, ...r }: tr.BotPrWatchRecord) => {
    const p: tr.BotPrWatchPatch = r
    return (RB.forEach((k) => delete p[k]), p)
  },
  patchApplied = (u: tr.BotPrWatchRecord | null, p: tr.BotPrWatchPatch) => {
    const m = u ? new Map(Object.entries(u)) : null
    return Boolean(m && Object.entries(p).every(([k, v]) => v === undefined || m.get(k) === v))
  }
export async function admitBotPrWatchDelivery(
  deps: BotPrWatchDeliveryDeps,
  ctx: BotPrWatchDeliveryCtx
): Promise<boolean> {
  const { store, botId, pr, eventKind, event, now, signal } = ctx,
    runEv = gh.buildPrWatchRunEvent(pr, eventKind, event),
    inst = gh.githubInstallationId(event, ctx.externalId),
    askerOf = (b: Bot) => aep.automationEventAsker(runEv, gitHubMembersOf(b.members, inst))
  let watches: tr.BotPrWatchRecord[] = [],
    watch: tr.BotPrWatchRecord | undefined,
    headSha = event.pr?.headSha ?? null,
    bot: Bot | undefined,
    asker: aep.AutomationEventAsker | null = null
  const input = () => {
    const snap = ctx.snapshot(),
      owner = tr.resolveBotPrWatchOwner(
        watches.filter((w) => snap.eligible.has(w.botId)),
        snap.hasExplicit
      )
    bot = snap.eligible.get(botId)
    asker = bot ? askerOf(bot) : 'other'
    return {
      watch: watch!,
      event: {
        event: eventKind,
        actor: event.actor,
        asker,
        prHeadSha: headSha,
        occurredAt: event.occurredAt
      },
      settings: deps.settings(),
      isSingleOwner: Boolean(bot && owner?.botId === botId),
      hasOtherOwner: Boolean(owner && owner.botId !== botId),
      owner,
      now
    }
  }
  const reload = async (syncUid?: string): Promise<'ok' | 'ack' | 'reject'> => {
    if (syncUid && !signal.aborted) {
      ;(await store.prWatchSync({ itemUid: syncUid }, now)).updatedWatches?.forEach(
        (updated) => !signal.aborted && ctx.onChanged({ updated })
      )
    }
    watches = !signal.aborted ? await store.prWatchByPr(pr) : []
    watch = watches.find((w) => w.botId === botId)
    return signal.aborted ? 'reject' : !watch || watch.lastKey === event.key ? 'ack' : 'ok'
  }
  let st = await reload()
  const p = st === 'ack' && !watch && !signal.aborted ? ctx.flushIfPending() : null
  st = p
    ? (await p, await reload())
    : st === 'ok' && watch && ctx.hasPendingItem(watch.itemUid)
      ? await reload(watch.itemUid)
      : st
  if (st !== 'ok' || !watch) {
    return st === 'ack'
  }
  let synced = false,
    prIsDraft: boolean | null = null,
    cur = input()
  const seen = new Set<string>()
  while (
    (eventKind === 'pr_merged' || eventKind === 'pr_closed') &&
    cur.hasOtherOwner &&
    cur.owner &&
    !seen.has(cur.owner.itemUid)
  ) {
    seen.add(cur.owner.itemUid)
    const r = await reload(cur.owner.itemUid)
    if (r !== 'ok') {
      return r === 'ack'
    }
    cur = input()
  }
  let decision = pol.preDraftRejection(cur)
  if (!decision) {
    const bypass = eventKind === 'pr_closed' || eventKind === 'pr_pushed',
      hintSha = headSha ?? watch.headSha,
      c = !bypass ? gh.lookupCachedPr(deps.githubCache().pr, pr) : null,
      fresh =
        c &&
        now - c.fetchedAt <= gh.PR_WATCH_FRESH_CACHE_MS &&
        (c.data.state === 'open' || c.data.state === 'draft') &&
        (watch.draft === null || c.fetchedAt > watch.updatedAt)
    if (fresh && (!hintSha || c.data.headSha?.toLowerCase() === hintSha.toLowerCase())) {
      prIsDraft = c.data.state === 'draft'
      headSha ??= c.data.headSha ?? null
    } else if (
      eventKind === 'pr_closed' ||
      watch.draftCheckedAt === null ||
      now - watch.draftCheckedAt >= tr.PR_WATCH_DRAFT_RETRY_COOLDOWN_MS
    ) {
      const live = await ctx.fetchMeta(pr, hintSha, bypass || watch.draft === true),
        r = await reload(watch.itemUid)
      if (r !== 'ok') {
        return r === 'ack'
      }
      synced = true
      if (!live) {
        void (
          input().isSingleOwner &&
          !watch.pausedReason &&
          (await store.prWatchUpdate(botId, pr, { draftCheckedAt: now }))
        )
      } else if (
        eventKind === 'pr_closed'
          ? live.state === 'open'
          : live.state !== 'open' && eventKind !== 'pr_merged'
      ) {
        return true
      } else {
        prIsDraft = live.draft
        headSha ??= live.headSha
      }
    }
    decision = pol.evaluateBotPrWatchEvent({ ...input(), prIsDraft })
  }
  if (!synced && decision.kind !== 'drop') {
    const r = await reload(watch.itemUid)
    if (r !== 'ok') {
      return r === 'ack'
    }
    decision = pol.evaluateBotPrWatchEvent({ ...input(), prIsDraft })
  }
  if (signal.aborted) {
    return false
  }
  const persist = async (patch?: tr.BotPrWatchPatch, term?: 'merged' | 'closed') => {
    if (term) {
      return Boolean(
        (await store.prWatchMarkTerminal(pr, term, event.key, now)) &&
        (ctx.onChanged({ terminalPr: pr }), true)
      )
    }
    const u = patch ? await store.prWatchUpdate(botId, pr, patch) : null
    return !patch ? true : patchApplied(u, patch) ? (ctx.onChanged({ updated: u! }), true) : false
  }
  if (decision.kind === 'drop') {
    void (eventKind === 'pr_ready' && ctx.onChanged({ clearMetaPr: pr }))
    await persist(
      decision.patch ? { ...decision.patch, lastKey: event.key } : undefined,
      decision.markTerminal
    )
    return true
  }
  const term = decision.kind === 'wake' ? decision.markTerminal : undefined
  if (
    (decision.kind === 'wake' && !bot) ||
    !(await persist({ ...decision.patch, lastKey: event.key }, term))
  ) {
    return false
  }
  const undo = (list: tr.BotPrWatchRecord[], paused: tr.BotPrWatchPauseReason | null) =>
    Promise.all(
      list.map(async (w) => {
        const ex = { lastKey: event.key, itemUid: w.itemUid, pausedReason: paused },
          rb = rollback(w),
          min = { lastKey: w.lastKey, ...(paused ? { pausedReason: w.pausedReason } : {}) },
          upd = (p: tr.BotPrWatchPatch, e: tr.BotPrWatchPatch) =>
            store.prWatchUpdate(w.botId, pr, p, e).catch(() => null),
          r = await upd(rb, { ...ex, ownerEventId: w.ownerEventId }),
          out = patchApplied(r, rb) ? r : await upd(min, ex)
        void (out && ctx.onChanged({ updated: out }))
      })
    )
  if (decision.kind === 'pause') {
    if (!signal.aborted && ctx.snapshot().eligible.has(botId)) {
      try {
        return (await deps.handOffItem(watch.itemUid, decision.handOffMessage), true)
      } catch (err) {
        warn(err)
      }
    }
    return (await undo([watch], decision.patch.pausedReason ?? null), false)
  }
  const stillWanted = () => {
    const s = ctx.snapshot(),
      cur = s.eligible.get(botId)
    return Boolean(
      !signal.aborted &&
      cur &&
      !s.hasExplicit &&
      (!pol.isPrWatchComment(eventKind) || askerOf(cur) !== 'other') &&
      (Boolean(term) || ctx.isWatchActive(watch!.itemUid))
    )
  }
  const { text: msg, run } = gh.buildPrWatchWake(botId, runEv, asker, headSha, now, stillWanted),
    delays = deps.wakeRetryDelaysMs ?? [250, 1_000]
  for (let i = 0; stillWanted(); i++) {
    try {
      return (await deps.wakeBot(bot!, watch.chatId, msg, run), true)
    } catch (err) {
      warn(err)
      if (
        (err instanceof Error && err.name === 'AbortError') ||
        i >= delays.length ||
        !stillWanted() ||
        !(await gh.waitAbortable(delays[i]!, signal))
      ) {
        break
      }
      ;(
        await store.prWatchSync({ itemUid: watch.itemUid }, now).catch(() => null)
      )?.updatedWatches?.forEach((updated) => !signal.aborted && ctx.onChanged({ updated }))
    }
  }
  return (await undo(term ? watches : [watch], term ?? null), false)
}
