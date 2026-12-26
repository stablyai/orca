import type {
  BotsListEndLine,
  OfflineBotHost
} from '../worktree/workspace-list/workspace-list-types'
import type { Translate } from '../i18n/mobile-i18n'
import { hostBotUnreachableLine, type HostBotListing } from './host-bot-listing'

/** One server that can't be reached says so by name (or by `onlyText`, why it can't); several say
 *  how many, and name them on tap. */
export function cantReachLine(
  hosts: readonly OfflineBotHost[],
  t: Translate,
  onlyText?: string
): BotsListEndLine | null {
  const [only] = hosts
  if (!only) {
    return null
  }
  return hosts.length === 1
    ? {
        key: `unlisted:${only.hostId}`,
        text:
          onlyText ??
          t('bots.list.cantReach', 'Can’t reach {{host}}. Its bots show when it’s back.', {
            host: only.label
          }),
        offlineHosts: hosts
      }
    : {
        key: 'unlisted:offline-hosts',
        text: t('bots.list.hostsOffline', '{{count}} hosts offline', { count: hosts.length }),
        offlineHosts: hosts
      }
}

/** Gathers the down servers a Bots list walks past, for its one end line about them. */
export function cantReachLines(t: Translate): {
  add: (listing: Extract<HostBotListing, { kind: 'unreachable' }>) => void
  lines: () => BotsListEndLine[]
} {
  const hosts: OfflineBotHost[] = []
  // One down server says why in its own words; several share one line.
  let onlyText: string | undefined
  return {
    add(listing) {
      // A server known to hold no bots says nothing.
      if (!listing.noBots) {
        hosts.push({ hostId: listing.hostId, label: listing.hostLabel })
        onlyText = hostBotUnreachableLine(listing.reason, listing.hostLabel, t)
      }
    },
    lines: () => {
      const line = cantReachLine(hosts, t, onlyText)
      return line ? [line] : []
    }
  }
}
