// Serialized PR-watch delivery admission, item revalidation, crash-safe persistence, and wake dispatch.
import type { Bot } from '../../shared/bot-types'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotRunFields } from './bot-run-message-body'
import { automationRunMemoryLabel } from './bot-turn-source'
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
  now: number
  signal: AbortSignal
  isWatchActive: (itemUid: string) => boolean
  flushIfPending: () => Promise<void> | null
  hasPendingItem: (uid: string) => boolean
  snapshot: () => { eligible: ReadonlyMap<string, Bot>; hasExplicit: boolean }
  fetchMeta: (
    pr: string,
    sha: string | null,
    raw?: boolean
  ) => Promise<gh.BotPrWatchLiveMeta | null>
  onChanged: (out: BotPrWatchDeliveryChange) => void
}
const DEFAULT_RETRY_MS = [250, 1_000] as const,
  RB_SKIP = ['itemUid', 'chatId', 'ownerEventId', 'scannedEventId', 'humanAt'] as const,
  warn = (err: unknown) => console.warn('[bots] pr-watch delivery error', err),
  isAbort = (e: unknown) => e instanceof Error && e.name === 'AbortError',
  rollback = ({ botId: _b, prSubject: _p, createdAt: _c, ...r }: tr.BotPrWatchRecord) => {
    const p: tr.BotPrWatchPatch = r
    RB_SKIP.forEach((k) => delete p[k])
    return p
  },
  patchApplied = (u: tr.BotPrWatchRecord | null, p: tr.BotPrWatchPatch) => {
    const m = u ? new Map(Object.entries(u)) : null
    return Boolean(m && Object.entries(p).every(([k, v]) => v === undefined || m.get(k) === v))
  }
function wakeRun(ctx: BotPrWatchDeliveryCtx, beforeDelivery: () => boolean): BotRunFields {
  const { botId, pr, eventKind: event, event: e, now } = ctx,
    actor = e.actor?.trim() || undefined,
    triggeredBy = { source: 'github' as const, event, place: pr, ...(actor ? { actor } : {}) },
    ev = { ...triggeredBy, ...(e.url ? { url: e.url } : {}) }
  return {
    memorySource: automationRunMemoryLabel('PR Watch', ev),
    triggeredBy,
    beforeDelivery,
    automationRun: {
      runId: `pr-watch:${botId}:${e.key}`,
      trigger: 'event',
      event: { ...ev, occurredAt: e.occurredAt },
      instructionsLength: 0,
      automation: {
        id: tr.botPrWatchAutomationId(botId),
        name: 'PR Watch',
        enabled: true,
        nextRunAt: 0,
        dtstart: 0,
        rrule: '',
        workspaceId: '',
        updatedAt: now
      }
    }
  }
}
export async function admitBotPrWatchDelivery(
  deps: BotPrWatchDeliveryDeps,
  ctx: BotPrWatchDeliveryCtx
): Promise<boolean> {
  const { store, botId, pr, eventKind, event, now, signal } = ctx
  let watches: tr.BotPrWatchRecord[] = [],
    watch: tr.BotPrWatchRecord | undefined,
    headSha = event.pr?.headSha ?? null,
    bot: Bot | undefined
  const input = () => {
    const snap = ctx.snapshot()
    bot = snap.eligible.get(botId)
    const owner = tr.resolveBotPrWatchOwner(
      watches.filter((w) => snap.eligible.has(w.botId)),
      snap.hasExplicit
    )
    const ev = {
      event: eventKind,
      actor: event.actor,
      prHeadSha: headSha,
      occurredAt: event.occurredAt
    }
    return {
      watch: watch!,
      event: ev,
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
  if (eventKind === 'pr_merged' || eventKind === 'pr_closed') {
    const seen = new Set<string>()
    while (cur.hasOtherOwner && cur.owner && !seen.has(cur.owner.itemUid)) {
      seen.add(cur.owner.itemUid)
      const r = await reload(cur.owner.itemUid)
      if (r !== 'ok') {
        return r === 'ack'
      }
      cur = input()
    }
  }
  let decision = pol.preDraftRejection(cur)
  if (!decision) {
    const bypass = eventKind === 'pr_closed' || eventKind === 'pr_pushed'
    const c = !bypass ? gh.lookupCachedPr(deps.githubCache().pr, pr) : null
    const fresh =
      c &&
      now - c.fetchedAt <= gh.PR_WATCH_FRESH_CACHE_MS &&
      c.data.state !== 'merged' &&
      c.data.state !== 'closed' &&
      (watch.draft === null || c.fetchedAt > watch.updatedAt)
    if (fresh && (!headSha || c.data.headSha?.toLowerCase() === headSha.toLowerCase())) {
      prIsDraft = c.data.state === 'draft'
      headSha ??= c.data.headSha ?? null
    } else if (
      eventKind === 'pr_closed' ||
      watch.draftCheckedAt === null ||
      now - watch.draftCheckedAt >= tr.PR_WATCH_DRAFT_RETRY_COOLDOWN_MS
    ) {
      const live = await ctx.fetchMeta(pr, headSha, bypass || watch.draft === true)
      const r = await reload(watch.itemUid)
      if (r !== 'ok') {
        return r === 'ack'
      }
      synced = true
      if (!live) {
        if (input().isSingleOwner && !watch.pausedReason) {
          await store.prWatchUpdate(botId, pr, { draftCheckedAt: now })
        }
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
  if (!synced && (decision.kind === 'wake' || decision.kind === 'pause')) {
    const r = await reload(watch.itemUid)
    if (r !== 'ok') {
      return r === 'ack'
    }
    decision = pol.evaluateBotPrWatchEvent({ ...input(), prIsDraft })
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
  if (signal.aborted) {
    return false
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
          min = { lastKey: w.lastKey, ...(paused !== null ? { pausedReason: w.pausedReason } : {}) }
        let r = await store
          .prWatchUpdate(w.botId, pr, rb, { ...ex, ownerEventId: w.ownerEventId })
          .catch(() => null)
        if (r && !patchApplied(r, rb)) {
          r = await store.prWatchUpdate(w.botId, pr, min, ex).catch(() => null)
        }
        void (r && ctx.onChanged({ updated: r }))
      })
    )
  if (decision.kind === 'pause') {
    if (!signal.aborted && ctx.snapshot().eligible.has(botId)) {
      try {
        await deps.handOffItem(watch.itemUid, decision.handOffMessage)
        return true
      } catch (err) {
        warn(err)
      }
    }
    return (await undo([watch], decision.patch.pausedReason ?? null), false)
  }
  const stillWanted = () => {
    const s = ctx.snapshot()
    return (
      !signal.aborted &&
      s.eligible.has(botId) &&
      !s.hasExplicit &&
      (Boolean(term) || ctx.isWatchActive(watch!.itemUid))
    )
  }
  const msg = gh.formatBotPrWatchWakeMessage(pr, eventKind, event, headSha),
    run = wakeRun(ctx, stillWanted),
    delays = deps.wakeRetryDelaysMs ?? DEFAULT_RETRY_MS
  for (let i = 0; stillWanted(); i++) {
    try {
      await deps.wakeBot(bot!, watch.chatId, msg, run)
      return true
    } catch (err) {
      warn(err)
      if (
        isAbort(err) ||
        i >= delays.length ||
        !stillWanted() ||
        !(await gh.waitAbortable(delays[i]!, signal))
      ) {
        break
      }
      const sync = await store.prWatchSync({ itemUid: watch.itemUid }, now).catch(() => null)
      sync?.updatedWatches?.forEach((updated) => !signal.aborted && ctx.onChanged({ updated }))
    }
  }
  await undo(term ? watches : [watch], term ?? null)
  return false
}
