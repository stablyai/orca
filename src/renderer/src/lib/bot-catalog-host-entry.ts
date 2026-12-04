// Per-host state records for bot-catalog-snapshot, kept apart to keep the snapshot store focused.
import type { Bot } from '../../../shared/bot-types'
import type { BotListWaits } from '../../../shared/bots/bot-list-waits'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { readKeptBotHostList } from './bot-host-kept-lists'
import { reuseEqualJson } from '../../../shared/reuse-equal-json'
import type { BotNeedsYouCounts } from '../../../shared/bots/bot-change-scope'
import type { ConnectorCloudStatus } from '../../../shared/bots/connector-cloud-status'

/** What a host's bots.list says of its link to Orca Cloud. */
export type BotHostConnectorStatus = ConnectorCloudStatus

/** A listed host is read while connected; a disconnected one keeps its last read, shown dimmed. A
 *  shared agent accepted moments ago is connecting: not callable yet, but not away either. */
export type BotHostState = 'live' | 'connecting' | 'offline'

export type BotHostEntry = {
  state: BotHostState
  bots: readonly Bot[]
  // Until the first full read, an empty list says nothing about whether the host has a bot. A list kept
  // from an earlier launch shows, but only this session's read says a bot missing from it is gone.
  listed: 'pending' | 'kept' | 'read' | 'failed'
  // Whether the host's Orca Cloud binds an event's run to its thread, from the last full read.
  threadReplies: boolean
  // Whether the host's Orca Cloud takes webhooks; undefined from an older host, which doesn't say.
  webhooks: boolean | undefined
  // Whether Orca Cloud refused the host's sign-in, so nothing reaches its bots until it signs in again.
  connectorNeedsSignIn: boolean
  // The host's link to Orca Cloud as its bots.list says it; undefined from an older host, or without Orca Cloud.
  connectorStatus: BotHostConnectorStatus | undefined
  // Each bot's waits from the last full read; an older host sends none.
  waits: BotListWaits
  // The agents showing a paired server's prompt, from the last full read; an older host sends none.
  pairedServerAskBotIds: readonly string[]
  // Each bot's Needs you items that aren't stale, from this session's last full read or items notice;
  // an older host sends none, and a kept list never carries them.
  // With each counted bot's newest event by anyone but its owner among those items (`othersLast`; an older
  // host sends none), so a window tells what is new to the owner without reading the items.
  needsYou: Pick<BotNeedsYouCounts, 'counts' | 'othersLast'> | undefined
  // When the host counted them (its clock), so an older count landing late never replaces a newer one;
  // and when (this clock) the next counted item goes stale.
  needsYouAt: number | undefined
  needsYouStaleAt: number | undefined
  // Whether this connection's last full read said the host keeps each bot's read cursor below its oldest unread
  // Needs you item (`itemsWatermark`): Mark all read is then one `readAll`. False until such a read lands.
  itemsWatermark: boolean
  // The runtime that answered that read; a Mark all read sent to another (restarted, replaced) one is refused.
  itemsWatermarkRuntimeId: string | undefined
  // Moves whenever the host goes live or offline: a fact read before it says nothing of the host now.
  epoch: number
  // The send number (`botHostLinkReadMark`) of the newest full read published, so a reply this window adopted
  // stands until a read sent after it lands.
  readSent: number
}

export function emptyBotHostEntry(state: BotHostState): BotHostEntry {
  return {
    state,
    bots: [],
    listed: 'pending',
    threadReplies: false,
    webhooks: undefined,
    connectorNeedsSignIn: false,
    connectorStatus: undefined,
    waits: {},
    pairedServerAskBotIds: [],
    needsYou: undefined,
    needsYouAt: undefined,
    needsYouStaleAt: undefined,
    itemsWatermark: false,
    itemsWatermarkRuntimeId: undefined,
    epoch: 0,
    readSent: 0
  }
}

/** Every bot names the host that listed it; a host stores `local` for its own bots. */
export function stampBotHostEntries(hostId: ExecutionHostId, bots: readonly Bot[]): readonly Bot[] {
  return bots.every((bot) => bot.hostId === hostId)
    ? bots
    : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stored type names only the host's own `local`; the listing host is the truth here.
      bots.map((bot) => ({ ...bot, hostId }) as Bot)
}

/** A paired server first listed this session starts from its kept last read, if any. */
export function startingBotHostEntry(hostId: ExecutionHostId, state: BotHostState): BotHostEntry {
  const kept = hostId === LOCAL_EXECUTION_HOST_ID ? null : readKeptBotHostList(hostId)
  return kept
    ? {
        state,
        bots: stampBotHostEntries(hostId, kept.bots),
        listed: 'kept',
        threadReplies: kept.threadReplies,
        webhooks: kept.webhooks,
        connectorNeedsSignIn: kept.connectorNeedsSignIn,
        connectorStatus: kept.connectorStatus,
        waits: kept.waits,
        pairedServerAskBotIds: [],
        needsYou: undefined,
        needsYouAt: undefined,
        needsYouStaleAt: undefined,
        // A kept list never carries the fact: only this session's read of the host says it.
        itemsWatermark: false,
        itemsWatermarkRuntimeId: undefined,
        epoch: 0,
        readSent: 0
      }
    : emptyBotHostEntry(state)
}

/** Takes the host's counts unless the entry holds a later count; none (an older host) clears them. */
export function takeBotHostNeedsYou(
  entry: BotHostEntry,
  needsYou: BotNeedsYouCounts | undefined
): void {
  if (!needsYou) {
    entry.needsYou = undefined
    entry.needsYouAt = undefined
    entry.needsYouStaleAt = undefined
    return
  }
  if (entry.needsYouAt !== undefined && needsYou.at < entry.needsYouAt) {
    return
  }
  const { counts, othersLast } = needsYou
  entry.needsYou = reuseEqualJson(entry.needsYou, othersLast ? { counts, othersLast } : { counts })
  entry.needsYouAt = needsYou.at === -Infinity ? undefined : needsYou.at
  entry.needsYouStaleAt =
    needsYou.staleInMs !== undefined ? Date.now() + needsYou.staleInMs : undefined
}

export function botHostEntryFacts(entry: BotHostEntry): unknown[] {
  return [
    entry.bots,
    entry.listed,
    entry.threadReplies,
    entry.webhooks,
    entry.waits,
    entry.pairedServerAskBotIds,
    entry.needsYou,
    entry.connectorNeedsSignIn,
    entry.connectorStatus,
    entry.itemsWatermark,
    // A new runtime behind the same host is a new watermark answer: a Mark all read captured before it is stale.
    entry.itemsWatermarkRuntimeId
  ]
}

export function sameBotHostEntryFacts(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.every((value, index) => Object.is(value, b[index]))
}
