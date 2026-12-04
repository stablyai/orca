// Mark all read on a bot whose host keeps the read cursor below the oldest unread item (`itemsWatermark`): one
// `readAll` up to the newest event on screen instead of a mark per row. Until the host answers, the bot's rows up
// to that event read as read here, and nothing is written: the reply's marks and cursor are adopted whole.
import { toast } from 'sonner'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import {
  readBotHostEpoch,
  readBotHostItemsWatermark,
  readBotHostItemsWatermarkRuntimeId,
  readBotHostState,
  readBots,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import {
  botHostGeneration,
  botHostLinkReadMark,
  botHostLinkReadSettledSince,
  subscribeBotHostLinkReads
} from '@/lib/bot-host-link-read'
import {
  adoptBotItemMarkReply,
  queueBotItemReadAll,
  type BotItemReadAllControl
} from '@/lib/bot-item-mark-host-sync'
import {
  clearBotItemReadAllProvisional as clearProvisional,
  hasBotItemReadAllProvisional,
  registerBotItemReadAllHold,
  resetBotItemReadAllOverlayForTest,
  setBotItemReadAllProvisional as setProvisional
} from '@/lib/bot-item-read-all-overlay'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../../../shared/bot-types'
import { botItemEventId } from '../../../../../shared/bots/bot-items'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { BOTS_LIST_TIMEOUT_MS } from '@/lib/bot-host-refresh'

/** How long a Mark all read waits for its host: after that, whether it applied is unknown. */
export const BOT_ITEM_READ_ALL_TIMEOUT_MS = 15_000

/** How long rows stay read past an unconfirmed Mark all read while no read of its host lands or fails: this
 *  computer's own list takes no deadline, so one that never answers must not hold them for the session. Past a
 *  paired host's list deadline, with room for its wait for a read slot, so a slow list still lands first. */
export const BOT_ITEM_READ_ALL_HOLD_MS = BOTS_LIST_TIMEOUT_MS + 10_000

/** What the host was when Mark all read was clicked: a call to any other state of it is never sent or adopted. */
export type BotItemReadAllCapability = {
  hostId: ExecutionHostId
  entryEpoch: number
  linkGeneration: number
  runtimeId: string | undefined
}

/** The host's state at the click, when its last read of this connection said `itemsWatermark`; else null. */
export function captureBotItemReadAllCapability(
  hostId: ExecutionHostId
): BotItemReadAllCapability | null {
  const entryEpoch = readBotHostEpoch(hostId)
  if (entryEpoch === null || !readBotHostItemsWatermark(hostId)) {
    return null
  }
  return {
    hostId,
    entryEpoch,
    linkGeneration: botHostGeneration(hostId),
    runtimeId: readBotHostItemsWatermarkRuntimeId(hostId)
  }
}

/** Whether the host is still as captured: live, the same connection, still saying `itemsWatermark`, from the same
 *  runtime. */
export function isBotItemReadAllCapabilityCurrent(cap: BotItemReadAllCapability): boolean {
  return (
    readBotHostState(cap.hostId) === 'live' &&
    readBotHostEpoch(cap.hostId) === cap.entryEpoch &&
    botHostGeneration(cap.hostId) === cap.linkGeneration &&
    readBotHostItemsWatermark(cap.hostId) &&
    readBotHostItemsWatermarkRuntimeId(cap.hostId) === cap.runtimeId
  )
}

export type BotItemReadAllHooks = {
  /** The newest event among the bot's rows unread now, from the inbox's current state; null for none. */
  recompute: () => number | null
  /** Marks this click's rows read the older way: the host changed before the call could go. */
  fallback: () => void
  /** Mark all read again over the inbox as it is then: a failure toast's "Try again". */
  retry: () => void
}

/** Not applied (refused, or items changed twice), or not known to have applied (timed out or lost on the way). */
type BotItemReadAllFailure = 'failed' | 'unconfirmed'

/** One toast per kind of failure, however many bots one click failed on: a later one replaces it. Both offer to
 *  try again over the inbox as it is then. */
function showBotItemReadAllFailure(kind: BotItemReadAllFailure, retry: () => void): void {
  const message =
    kind === 'failed'
      ? translate('activityInbox.markAllReadFailed', "Couldn't mark all read")
      : translate('activityInbox.markAllReadUnconfirmed', "Couldn't confirm mark all read")
  toast.error(message, {
    id: `activity-inbox-mark-all-read-${kind}`,
    // A short outcome with its action beside it, not wrapped under the copy.
    classNames: INLINE_ACTION_CLASS_NAMES,
    action: {
      label: translate('activityInbox.markAllReadTryAgain', 'Try again'),
      // The toast closes itself once its action runs.
      onClick: () => retry()
    }
  })
}

class BotItemReadAllRefused extends Error {}

/**
 * Keeps an unconfirmed call's rows read until a read of its host sent from now lands (it says whether the call
 * applied) or fails, or the host goes away or offline, the bot is gone, the sync stops, or the hold runs out.
 * The read is the one the call's own update ends with: one sent while any update of the host is out is set
 * aside unread, so it ends nothing. Nothing is sent again.
 */
function holdUntilHostReads(bot: Pick<Bot, 'id' | 'hostId'>, botKey: string, token: symbol): void {
  const mark = botHostLinkReadMark()
  const check = (): void => {
    if (
      botHostLinkReadSettledSince(bot.hostId, mark) ||
      readBotHostState(bot.hostId) !== 'live' ||
      !botStillListed(bot)
    ) {
      release()
    }
  }
  const stopReads = subscribeBotHostLinkReads(check)
  const stopBots = subscribeToBotChanges(check)
  const timer = setTimeout(() => release(), BOT_ITEM_READ_ALL_HOLD_MS)
  const release = (): void => {
    clearTimeout(timer)
    stopReads()
    stopBots()
    forget()
    clearProvisional(botKey, token)
  }
  const forget = registerBotItemReadAllHold(release)
  check()
}

/** Resolves with the call, or rejects once `signal` aborts: this computer's own host takes no deadline. */
function untilAborted<T>(call: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(signal.reason ?? new Error('aborted'))
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    call.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

function botStillListed(bot: Pick<Bot, 'id' | 'hostId'>): boolean {
  return readBots().some((entry) => entry.hostId === bot.hostId && entry.id === bot.id)
}

async function runReadAll(
  bot: Pick<Bot, 'id' | 'hostId'>,
  cap: BotItemReadAllCapability,
  first: { token: symbol; through: number; followUp: boolean; lifetime: number },
  hooks: BotItemReadAllHooks,
  control: BotItemReadAllControl
): Promise<void> {
  const botKey = botRefKey(bot)
  let { token, through } = first
  // A second click made while the first was on its way never goes over an Unread made after it.
  if (first.followUp && !control.mayResend()) {
    clearProvisional(botKey, token)
    return
  }
  const deadline = new AbortController()
  const abortWith = (reason: string): void => {
    if (!deadline.signal.aborted) {
      deadline.abort(new Error(reason))
    }
  }
  const onStop = (): void => abortWith('stopped')
  control.signal.addEventListener('abort', onStop, { once: true })
  // The host leaving, going offline and back, or the bot's deletion ends the call: its reply would say nothing.
  const stopWatch = subscribeToBotChanges(() => {
    if (!isBotItemReadAllCapabilityCurrent(cap) || !botStillListed(bot)) {
      abortWith('host changed')
    }
  })
  const timer = setTimeout(() => abortWith('timeout'), BOT_ITEM_READ_ALL_TIMEOUT_MS)
  // Set when the rows stay read here past this call, until the host's next list says whether it applied.
  let heldUntilRefresh = false
  try {
    for (let attempt = 0; ; attempt += 1) {
      let sent = false
      try {
        const reply = await untilAborted(
          callBotRpc<unknown>(
            bot,
            'bots.items.owner.opened',
            {
              botId: bot.id,
              readAll: { through: botItemEventId(through) },
              intent: control.intent
            },
            {
              timeoutMs: BOT_ITEM_READ_ALL_TIMEOUT_MS,
              signal: deadline.signal,
              expectedEnvironmentRuntimeId: cap.runtimeId,
              beforeSend: () => {
                if (
                  deadline.signal.aborted ||
                  !control.isCurrent() ||
                  !isBotItemReadAllCapabilityCurrent(cap)
                ) {
                  throw new BotItemReadAllRefused('the host changed before Mark all read went')
                }
                sent = true
              }
            }
          ),
          deadline.signal
        )
        // Only a reply for the host as clicked, while this is still the bot's Mark all read, is adopted.
        // A reply not adopted is read over by the host's list this call's update ends with.
        if (control.isCurrent() && isBotItemReadAllCapabilityCurrent(cap)) {
          adoptBotItemMarkReply(bot, reply)
        }
        return
      } catch (error) {
        if (control.signal.aborted) {
          return
        }
        if (!sent) {
          clearProvisional(botKey, token)
          // Nothing reached the host: this click's rows are marked read the older way.
          if (botStillListed(bot)) {
            hooks.fallback()
          }
          return
        }
        if (error instanceof RuntimeRpcCallError && error.code === 'item_changed') {
          clearProvisional(botKey, token)
          if (attempt > 0 || !control.mayResend() || !control.isCurrent()) {
            showBotItemReadAllFailure('failed', hooks.retry)
            return
          }
          // Recomputed from what the inbox holds now: nothing left unread is caught up, with no toast.
          const next = hooks.recompute()
          if (next === null) {
            return
          }
          token = Symbol('readAll')
          through = next
          setProvisional(botKey, token, through, first.lifetime)
          continue
        }
        if (error instanceof RuntimeRpcCallError) {
          clearProvisional(botKey, token)
          showBotItemReadAllFailure('failed', hooks.retry)
          return
        }
        // Timed out or lost on the way: the host may still have applied it. The next list read says, so the rows
        // stay read here until it lands rather than flicking unread and back.
        if (botStillListed(bot)) {
          showBotItemReadAllFailure('unconfirmed', hooks.retry)
        }
        heldUntilRefresh = true
        holdUntilHostReads(bot, botKey, token)
        return
      }
    }
  } finally {
    clearTimeout(timer)
    stopWatch()
    control.signal.removeEventListener('abort', onStop)
    if (!heldUntilRefresh) {
      clearProvisional(botKey, token)
    }
  }
}

/**
 * Marks the bot's items read up to event `through` with one `readAll`, queued behind this window's earlier edits
 * of the bot. False when its host can't take one now: the caller marks the rows the older way.
 */
export function readAllBotItems(
  bot: Pick<Bot, 'id' | 'hostId'>,
  through: number,
  hooks: BotItemReadAllHooks
): boolean {
  const cap = captureBotItemReadAllCapability(bot.hostId)
  if (!cap || !Number.isSafeInteger(through) || through <= 0) {
    return false
  }
  const botKey = botRefKey(bot)
  const token = Symbol('readAll')
  // `lifetime` is the queuing sync's, known once queued; the call runs after a send debounce, never before.
  const first = { token, through, followUp: hasBotItemReadAllProvisional(botKey), lifetime: 0 }
  const queued = queueBotItemReadAll(bot, through, {
    run: (control) => runReadAll(bot, cap, first, hooks, control)
  })
  if (!queued) {
    return false
  }
  first.lifetime = queued.lifetime
  setProvisional(botKey, token, through, queued.lifetime)
  return true
}

export function resetBotItemReadAllForTest(): void {
  resetBotItemReadAllOverlayForTest()
}
