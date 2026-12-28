import {
  acceptsEarlierBotGroupPage,
  type BotGroupTranscript
} from '../../../src/shared/bots/groups/bot-group-transcript'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { PhoneBot } from './core/host-bots-operations'
import { readHostBots, type HostBotsRead } from './core/host-bots-read'

// Deletion removes group membership before it finishes closing sessions and removing the bot.
// An ordinary departure leaves the bot on the host, so only recheck on a few existing polls.
const DEPARTURE_POLLS = 3

export function relayedGroupRoster(
  client: RpcClient,
  hostKey: string,
  initial: BotGroupTranscript | null,
  setBots: (bots: PhoneBot[]) => void
) {
  let historyChecked = false
  let listed = new Map<string, PhoneBot>()
  let restored: Set<string> | undefined
  const tracked = new Set<string>()
  let observed = initial?.group
  const departures = new Map<string, number>()
  let checking: AbortController | undefined

  function trackDepartures(
    previous: BotGroupTranscript['group'] | null,
    page: BotGroupTranscript,
    read: HostBotsRead | null
  ): boolean {
    const members = new Set(page.group.members.map((member) => member.botId))
    let departed = false
    const track = ({ botId }: { botId: string }) => {
      const sender = historyChecked || previous ? listed.has(botId) : undefined
      if (!previous && (sender === false || tracked.has(botId))) {
        return
      }
      if (!members.has(botId) && (read?.kind !== 'bots' || read.incomplete || sender)) {
        // Check a newly observed departure immediately. A historical sender can wait for the next poll.
        const immediate = previous && read?.kind === 'bots'
        tracked.add(botId)
        departures.set(botId, immediate ? DEPARTURE_POLLS + 1 : DEPARTURE_POLLS)
        departed = true
      }
    }
    if (previous) {
      for (const id of members) {
        departures.delete(id)
        tracked.delete(id)
      }
      previous.members.forEach(track)
    } else {
      // Only senders in earlier posts can be identified as former members on first load.
      for (const post of page.messages) {
        post.turns.forEach(track)
      }
      page.replies?.forEach(({ turn }) => track(turn))
    }
    return departed
  }

  const applyRoster = (read: Extract<HostBotsRead, { kind: 'bots' }>) => {
    listed = new Map(read.bots.map((bot) => [bot.id, bot]))
    restored = undefined
    if (!read.incomplete) {
      for (const id of tracked) {
        if (!listed.has(id)) {
          tracked.delete(id)
          departures.delete(id)
        }
      }
    }
  }
  const checkRoster = () => {
    if (checking || departures.size === 0) {
      return
    }
    // Count attempts, even on failure. A slow check must not block transcript polls.
    const checkingIds = new Set(departures.keys())
    for (const [id, left] of departures) {
      if (left === 1) {
        departures.delete(id)
      } else {
        departures.set(id, left - 1)
      }
    }
    const check = new AbortController()
    checking = check
    void readHostBots(client, hostKey, { signal: check.signal }, undefined, {
      bindPeer: false,
      roomCheck: checkingIds
    }).then((read) => {
      if (check.signal.aborted) {
        return
      }
      checking = undefined
      if (read.kind !== 'bots' || !read.missingSenders) {
        return
      }
      // A private check must not introduce an unrelated bot before its normal join refresh.
      let changed = false
      for (const bot of read.bots) {
        const current = listed.get(bot.id)
        if (
          current?.folderWorkspaceId !== bot.folderWorkspaceId ||
          current?.shareViewer?.accountId !== bot.shareViewer?.accountId
        ) {
          if (!current) {
            // A bot restored by a private read still needs a full listing if it rejoins.
            restored ??= new Set()
            restored.add(bot.id)
          }
          listed.set(bot.id, bot)
          changed = true
        }
      }
      for (const id of read.missingSenders) {
        departures.delete(id)
        tracked.delete(id)
        changed = listed.delete(id) || changed
      }
      if (changed) {
        setBots([...listed.values()])
      }
    })
  }

  return {
    cancel() {
      checking?.abort()
      checking = undefined
    },
    check: checkRoster,
    earlier(current: BotGroupTranscript | null, page: BotGroupTranscript) {
      if (!current) {
        return
      }
      const latest =
        observed && observed.revision >= current.group.revision
          ? { ...current, group: observed }
          : current
      if (acceptsEarlierBotGroupPage(latest, page)) {
        trackDepartures(null, page, null)
      }
    },
    needsRefresh(
      page: BotGroupTranscript,
      changed: boolean,
      previous: BotGroupTranscript | null,
      read: HostBotsRead | null,
      retained: BotGroupTranscript | null
    ): boolean {
      if (read?.kind === 'bots') {
        applyRoster(read)
        if (!historyChecked && read.enabled) {
          historyChecked = true
          // Earlier pages may have arrived before the first roster read recovered.
          if (retained) {
            trackDepartures(null, retained, read)
          }
          trackDepartures(null, page, read)
        }
      }
      // A queued poll can start before React commits the previous page.
      if (previous && (!observed || previous.group.revision > observed.revision)) {
        observed = previous.group
      }
      let departed = false
      if (changed && (!observed || page.group.revision >= observed.revision)) {
        if (observed) {
          departed = trackDepartures(observed, page, read)
        }
        observed = page.group
      }
      if (read) {
        if (departed && read.kind === 'bots') {
          checkRoster()
        }
        return false
      }
      return (
        departed ||
        page.group.members.some(({ botId }) => !listed.has(botId) || restored?.has(botId))
      )
    }
  }
}
