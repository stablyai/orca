// Shared drain runtime types, bounded state helpers, confirmation readback, and startup unlink reconciliation.
import type { Bot } from '#shared/bot-types'
import { formatBotItemNumber } from '#shared/bots/items/bot-items'
import type {
  ConnectorItemAskSyncRequest,
  ConnectorItemAskSyncResponse
} from '#shared/connector-item-ask-contract'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import type { ConnectorResult } from '../../connector-cloud/connector-cloud-request'
import { botItemLinkMatchesOrigin } from './bot-item-answer-format'
import type { BotItemCardSource, BotItemSlackIntentRecord } from './bot-item-slack-origin'
import type { BotItemsRemote } from './bot-items-ops'
import * as bo from '../../telemetry/bot-outcomes'

const CONFIRM_MS = [2_000, 5_000, 10_000] as const
const MAX_STATE_KEYS = 500

export type TimerHandle = { cancel: () => void }
export type RetryState = { attempts: number; nextAt: number; exhausted: boolean }
export type SlackDrainUnlinkedBinding = { source: string; externalId: string; botId?: string }
export type SlackDrainLiveLink = Pick<
  ExternalConversationLink,
  'source' | 'externalId' | 'bot' | 'muted'
> &
  Partial<Pick<ExternalConversationLink, 'sessionId' | 'paneKey'>>
export type SlackDrainLinkLookup = SlackDrainLiveLink | null | 'unavailable'
export type BotItemSlackDrainDeps = {
  existingStore: () => Promise<BotItemsRemote | null>
  /** Read fresh from the profile: checked before each send. */
  accountId: () => string | null
  /** From memory, so an item write with nothing to send reads no profile. */
  knownAccountId: () => string | null
  hostId: () => Promise<string | null> | string | null
  cloudFeatures: () => ReadonlySet<string> | null
  refreshCloudFeatures?: () => void
  hasActiveHello?: () => boolean
  bot: (
    id: string
  ) => (Pick<Bot, 'id' | 'paused'> & { notifications?: { needsPermission: boolean } }) | undefined
  linkOfChat: (botId: string, rootChatId: string) => Promise<SlackDrainLinkLookup>
  replyPending?: (link: SlackDrainLiveLink) => Promise<boolean> | boolean
  sync: (
    req: ConnectorItemAskSyncRequest,
    signal: AbortSignal,
    intent: BotItemSlackIntentRecord
  ) => Promise<ConnectorResult<ConnectorItemAskSyncResponse>>
  note: (botId: string, rootChatId: string, noteId: string, text: string) => Promise<unknown>
  /** An app this computer posts to itself, instead of Slack through the cloud. */
  local?: {
    source: BotItemCardSource
    name: string
    /** Takes tokens out before options are compared; the cloud does it for Slack. */
    mask: <T>(value: T) => T
  }
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => TimerHandle
  maxConcurrency?: number
  retryDelaysMs?: readonly number[]
  confirmDelaysMs?: readonly number[]
  warn?: (error: unknown) => void
}
export type DrainRuntime = {
  deps: BotItemSlackDrainDeps
  now: () => number
  setTimer: (fn: () => void, ms: number) => TimerHandle
  warn: (error: unknown) => void
  stale: (epoch: number, signal: AbortSignal) => boolean
  signal: () => AbortSignal
  requestRerun: () => void
  retries: Map<string, RetryState>
  receipts: Map<string, string>
  noted: Set<string>
  deferred: Set<string>
  /** The cloud refused a new card since its last hello, whose features are then out of date. */
  cardsRefused: boolean
  settleGen: number
  confirmTimers: Map<string, TimerHandle>
  confirmGen: Map<string, number>
}
export type DrainPassCtx = {
  rt: DrainRuntime
  store: BotItemsRemote
  accountId: string
  epoch: number
  signal: AbortSignal
  postPass?: bo.SlackQuestionCardPostPass
}

/** The assistant is paused, or its owner wants none of its questions. */
export const botWantsNoCards = (
  bot: { paused: boolean; notifications?: { needsPermission?: boolean } } | undefined
): boolean => bot?.paused === true || bot?.notifications?.needsPermission === false

export const cycleKey = (uid: string, cycle: number) => `${uid}:${cycle}`
export const revKey = (uid: string, cycle: number, rev: number) => `${uid}:${cycle}:${rev}`
export function setBounded<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_STATE_KEYS) {
    map.delete(map.keys().next().value!)
  }
}
export const openTarget = (i: BotItemSlackIntentRecord) => ({
  uid: i.itemUid,
  cycle: i.cycle,
  revision: i.revision
})

export async function noteOnce(
  rt: DrainRuntime,
  i: BotItemSlackIntentRecord,
  num: number,
  reason: string
) {
  const key = revKey(i.itemUid, i.cycle, i.revision)
  if (!rt.noted.has(key)) {
    rt.noted.add(key)
    if (rt.noted.size > MAX_STATE_KEYS) {
      rt.noted.delete(rt.noted.values().next().value!)
    }
    const msg = `Item ${formatBotItemNumber(num)}'s question wasn't posted in ${rt.deps.local ? `the ${rt.deps.local.name} chat` : 'the Slack thread'}: ${reason}.`
    await rt.deps.note(i.botId, i.rootChatId, `item-slack-drain:${key}`, msg).catch(rt.warn)
  }
}

const bumpConfirmGen = (rt: DrainRuntime, cKey: string): number => {
  const next = (rt.confirmGen.get(cKey) ?? 0) + 1
  setBounded(rt.confirmGen, cKey, next)
  return next
}

export const cancelConfirm = (rt: DrainRuntime, cKey: string): void => {
  bumpConfirmGen(rt, cKey)
  rt.confirmTimers.get(cKey)?.cancel()
  rt.confirmTimers.delete(cKey)
}

export function scheduleConfirm(
  ctx: Pick<DrainPassCtx, 'rt' | 'accountId' | 'epoch'>,
  i: BotItemSlackIntentRecord,
  num: number,
  req: ConnectorItemAskSyncRequest,
  attempt: number
): void {
  const { rt, accountId, epoch } = ctx
  const delays = rt.deps.confirmDelaysMs ?? CONFIRM_MS
  const cKey = cycleKey(i.itemUid, i.cycle)
  const rKey = revKey(i.itemUid, i.cycle, i.revision)
  const gen = bumpConfirmGen(rt, cKey)
  rt.confirmTimers.get(cKey)?.cancel()
  rt.confirmTimers.delete(cKey)
  if (attempt >= delays.length || rt.stale(epoch, rt.signal())) {
    return
  }
  const telStale = (s: AbortSignal) =>
    rt.stale(epoch, s) || rt.confirmGen.get(cKey) !== gen || rt.deps.knownAccountId() !== accountId
  const obsolete = (sig: AbortSignal) =>
    rt.stale(epoch, sig) || rt.confirmGen.get(cKey) !== gen || rt.deps.accountId() !== accountId
  const run = async () => {
    const sig = rt.signal()
    if (obsolete(sig)) {
      return
    }
    const store = await rt.deps.existingStore()
    if (!store || obsolete(sig)) {
      return
    }
    const isOpen = async () =>
      (await store.slackIntentsForItem(i.itemUid)).some(
        (r) => r.cycle === i.cycle && r.state === 'open' && r.revision === i.revision
      )
    if (!(await isOpen()) || obsolete(sig)) {
      return
    }
    const emit = async (...a: Parameters<typeof bo.reportSlackQuestionCardConfirm>) => {
      const ok = !telStale(sig) && bo.canEmit('slack_question_card')
      if (ok && (await isOpen().catch(() => false)) && !telStale(sig)) {
        bo.reportSlackQuestionCardConfirm(...a)
      }
    }
    const res = await rt.deps.sync(req, sig, i)
    if (obsolete(sig)) {
      return
    }
    if (!res.ok) {
      if (res.status !== 401 && attempt + 1 < delays.length) {
        return scheduleConfirm({ rt, accountId, epoch }, i, num, req, attempt + 1)
      }
      const r = res.status === 401 ? 'confirmation_unauthorized' : 'confirmation_timeout'
      return emit(rKey, 'queued_unconfirmed', r)
    }
    const { status, receiptId, error } = res.value
    if (receiptId) {
      setBounded(rt.receipts, cKey, receiptId)
    }
    if (status === 'posted') {
      await emit(rKey, 'posted')
    } else if (status === 'retired') {
      rt.receipts.delete(cKey)
    } else if (status === 'failed' || status === 'active_cycle_conflict') {
      if (status === 'failed') {
        await noteOnce(rt, i, num, error ?? 'Slack delivery failed')
      }
      await emit(rKey, 'failed', status === 'failed' ? 'delivery_failed' : 'active_cycle_conflict')
    } else if (status === 'queued') {
      if (attempt + 1 < delays.length) {
        return scheduleConfirm({ rt, accountId, epoch }, i, num, req, attempt + 1)
      }
      await emit(rKey, 'queued_unconfirmed', 'confirmation_timeout')
    }
  }
  const timer = rt.setTimer(() => {
    rt.confirmTimers.delete(cKey)
    void run().catch((e) => !rt.stale(epoch, rt.signal()) && rt.warn(e))
  }, delays[attempt]!)
  rt.confirmTimers.set(cKey, timer)
}

export async function reconcileUnlinkedOpenIntents({
  rt,
  store,
  epoch,
  signal
}: Pick<DrainPassCtx, 'rt' | 'store' | 'epoch' | 'signal'>): Promise<void> {
  const hostId = await rt.deps.hostId()
  if (!hostId || rt.stale(epoch, signal)) {
    return
  }
  for (let afterUid = '', afterCycle = 0; ;) {
    const page = await store.slackIntentsOpen(200, afterUid, afterCycle)
    if (page.length === 0 || rt.stale(epoch, signal)) {
      return
    }
    for (const i of page) {
      if (rt.stale(epoch, signal)) {
        return
      }
      if (i.hostId !== hostId) {
        continue
      }
      if (!rt.deps.bot(i.botId)) {
        await store.retireSlackIntents(openTarget(i), 'canceled', rt.now())
        continue
      }
      if (i.ackedRevision > 0 && botWantsNoCards(rt.deps.bot(i.botId))) {
        await store.retireSlackIntents(openTarget(i), 'continue_in_orca', rt.now())
        continue
      }
      const link = await rt.deps.linkOfChat(i.botId, i.rootChatId)
      if (
        link !== 'unavailable' &&
        !rt.stale(epoch, signal) &&
        !botItemLinkMatchesOrigin(link, i)
      ) {
        await store.retireSlackIntents(openTarget(i), 'moved_on', rt.now())
      }
    }
    if (page.length < 200) {
      return
    }
    ;({ itemUid: afterUid, cycle: afterCycle } = page.at(-1)!)
  }
}
