import { useEffect } from 'react'
import type { BotRowStatus } from '../../../src/shared/bots/sidebar/bot-row-status'
import type { Section } from '../worktree/workspace-list/workspace-list-types'
import type { HostBotListing } from './host-bot-sections'
import { publishHostBotOthersWork, publishHostBotStatuses } from './core/host-bot-store'
import { hostBotsKey } from './core/host-bots-read'

/** Hands each bot's rolled-up row status, and others' work, to its home's header and panel, so
 *  both show one state. */
export function usePublishedBotStatuses(
  pairedHostId: string | undefined,
  bots: readonly HostBotListing[],
  sections: readonly Section[],
  paused = false
): void {
  useEffect(() => {
    if (!pairedHostId || paused) {
      return
    }
    const byKey = new Map(
      bots.map((listing) => [
        hostBotsKey(pairedHostId, listing.hostId),
        new Map<string, BotRowStatus>()
      ])
    )
    for (const { row, view } of sections.flatMap((section) => section.data)) {
      if (view.botFacts) {
        byKey
          .get(hostBotsKey(pairedHostId, row.hostId))
          ?.set(view.botFacts.botId, view.botFacts.status)
      }
    }
    byKey.forEach((statuses, key) => publishHostBotStatuses(key, statuses))
    for (const listing of bots) {
      publishHostBotOthersWork(
        hostBotsKey(pairedHostId, listing.hostId),
        listing.kind === 'listed' ? listing.othersWork : undefined
      )
    }
    // A row the list no longer draws leaves its header to read the home's own chats.
    return () => byKey.forEach((_, key) => publishHostBotStatuses(key, new Map()))
  }, [pairedHostId, bots, sections, paused])
}
