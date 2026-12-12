import type {
  BotsListEndLine,
  OfflineBotHost
} from '../worktree/workspace-list/workspace-list-types'
import type { Translate } from '../i18n/mobile-i18n'

/** One server that can't be reached says so by name; several say how many, and name them on tap. */
export function cantReachLine(
  hosts: readonly OfflineBotHost[],
  t: Translate
): BotsListEndLine | null {
  const [only] = hosts
  if (!only) {
    return null
  }
  return hosts.length === 1
    ? {
        key: `unlisted:${only.hostId}`,
        text: t('bots.list.cantReach', 'Can’t reach {{host}}. Its bots show when it’s back.', {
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
