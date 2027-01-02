// Per-host state records for bot-catalog-snapshot, kept apart to keep the snapshot store focused.
import type { Bot } from '#shared/bot-types'
import type { BotListWaits } from '#shared/bots/automations/bot-list-waits'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { readKeptBotHostList } from './bot-host-kept-lists'
import { reuseEqualJson } from '#shared/reuse-equal-json'
import type { BotNeedsYouCounts } from '#shared/bots/core/bot-change-scope'
import type { BotWorkIntro } from '#shared/bots/settings/bot-work-intro'
import type { ConnectorCloudStatus } from '#shared/bots/connectors/connector-cloud-status'

/** What a host's bots.list says of its link to Orca Cloud. */
export type BotHostConnectorStatus = ConnectorCloudStatus

/** A listed host is read while connected; a disconnected one keeps its last read, shown dimmed. A
 *  shared agent accepted moments ago is connecting: not callable yet, but not away either. One
 *  whose computer has as many connections as it takes is full: on, but it let this computer in no more. */
export type BotHostState = 'live' | 'connecting' | 'offline' | 'full'

export type BotHostEntry = {
  state: BotHostState
  bots: readonly Bot[]
  // The bots as the host last answered them, without the edits still on their way.
  confirmed: readonly Bot[]
  // Until the first full read, an empty list says nothing about whether the host has a bot. A list kept
  // from an earlier launch shows, but only this session's read says a bot missing from it is gone.
  listed: 'pending' | 'kept' | 'read' | 'failed'
  // Whether this session's first read ended, answered or not; a kept list shows either way.
  firstReadEnded: boolean
  // Whether the host's Orca Cloud binds an event's run to its thread, from the last full read.
  threadReplies: boolean
  // Whether the host's Orca Cloud takes webhooks; undefined from an older host, which doesn't say.
  webhooks: boolean | undefined
  // Whether the host's Orca Cloud sends events of Teams; undefined until it answered the host, from an older
  // host, and for a kept list.
  teamsEvents: boolean | undefined
  // Whether Orca Cloud refused the host's sign-in, so nothing reaches its bots until it signs in again.
  connectorNeedsSignIn: boolean
  // The host's link to Orca Cloud as its bots.list says it; undefined from an older host, or without Orca Cloud.
  connectorStatus: BotHostConnectorStatus | undefined
  // What the host's owner was told of the work settings, from this session's last full read.
  workIntro: BotWorkIntro | undefined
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
}

export function emptyBotHostEntry(state: BotHostState): BotHostEntry {
  return {
    state,
    bots: [],
    confirmed: [],
    listed: 'pending',
    firstReadEnded: false,
    threadReplies: false,
    webhooks: undefined,
    teamsEvents: undefined,
    connectorNeedsSignIn: false,
    connectorStatus: undefined,
    workIntro: undefined,
    waits: {},
    pairedServerAskBotIds: [],
    needsYou: undefined,
    needsYouAt: undefined,
    needsYouStaleAt: undefined
  }
}

function normalizeShareViewer(viewer: Bot['shareViewer']): Bot['shareViewer'] {
  if (!viewer) {
    return viewer
  }
  const ownerName = viewer.ownerName?.trim() || null
  const teammatesChanged = viewer.teammates.some((person) => person.name !== person.name.trim())
  if (ownerName === viewer.ownerName && !teammatesChanged) {
    return viewer
  }
  return {
    ...viewer,
    ownerName,
    teammates: teammatesChanged
      ? viewer.teammates.map((person) => ({ ...person, name: person.name.trim() }))
      : viewer.teammates
  }
}

/** Every bot names the host that listed it; a host stores `local` for its own bots. */
export function stampBotHostEntries(hostId: ExecutionHostId, bots: readonly Bot[]): readonly Bot[] {
  let changed = false
  const next = bots.map((bot) => {
    const shareViewer = normalizeShareViewer(bot.shareViewer)
    if (bot.hostId === hostId && shareViewer === bot.shareViewer) {
      return bot
    }
    changed = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stored type names only the host's own `local`; the listing host is the truth here.
    return { ...bot, hostId, ...(shareViewer !== undefined ? { shareViewer } : {}) } as Bot
  })
  return changed ? next : bots
}

/** A paired server first listed this session starts from its kept last read, if any. */
export function startingBotHostEntry(hostId: ExecutionHostId, state: BotHostState): BotHostEntry {
  const kept = hostId === LOCAL_EXECUTION_HOST_ID ? null : readKeptBotHostList(hostId)
  const bots = stampBotHostEntries(hostId, kept?.bots ?? [])
  return kept
    ? {
        state,
        bots,
        confirmed: bots,
        listed: 'kept',
        firstReadEnded: false,
        threadReplies: kept.threadReplies,
        webhooks: kept.webhooks,
        teamsEvents: undefined,
        connectorNeedsSignIn: kept.connectorNeedsSignIn,
        connectorStatus: kept.connectorStatus,
        workIntro: undefined,
        waits: kept.waits,
        pairedServerAskBotIds: [],
        needsYou: undefined,
        needsYouAt: undefined,
        needsYouStaleAt: undefined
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
    entry.firstReadEnded,
    entry.threadReplies,
    entry.webhooks,
    entry.teamsEvents,
    entry.waits,
    entry.pairedServerAskBotIds,
    entry.needsYou,
    entry.connectorNeedsSignIn,
    entry.connectorStatus,
    entry.workIntro
  ]
}

export function sameBotHostEntryFacts(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.every((value, index) => Object.is(value, b[index]))
}
