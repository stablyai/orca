import { useState } from 'react'
import { History, Trash2 } from 'lucide-react-native'
import { parseExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { ActionSheetModal, type ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { MobileRemoveHostSheet } from '../fleet/MobileRemoveHostSheet'
import { MobileHostBotHistorySheet } from './MobileHostBotHistorySheet'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHostClient } from '../transport/connection/host-client-hooks'
import type { OfflineBotHost } from '../worktree/workspace-list/workspace-list-types'

type OfflineHostTarget = { environmentId: string; name: string; pairedHostId: string }

/** The Bots list's down servers, each to remove (a gone pool pod) or to see the bots it held. */
export function MobileOfflineBotHostsSheet(props: {
  hosts: readonly OfflineBotHost[] | null
  /** The computer relaying them, when the hosts don't carry their own. */
  pairedHostId?: string
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const [removing, setRemoving] = useState<OfflineHostTarget | null>(null)
  const [viewing, setViewing] = useState<OfflineHostTarget | null>(null)
  // The computer relaying it is the coordinator that forgets it.
  const { client } = useHostClient(removing?.pairedHostId)
  const actions = (props.hosts ?? []).flatMap((host): ActionSheetAction[] => {
    const parsed = parseExecutionHostId(host.hostId)
    const pairedHostId = host.pairedHostId ?? props.pairedHostId
    if (parsed?.kind !== 'runtime' || !pairedHostId) {
      return []
    }
    const target = { environmentId: parsed.environmentId, name: host.label, pairedHostId }
    return [
      {
        id: `remove:${host.hostId}`,
        label: t('bots.offlineHosts.remove', 'Remove {{host}}', { host: host.label }),
        icon: Trash2,
        destructive: true,
        group: host.hostId,
        closeBeforePress: true,
        onPress: () => setRemoving(target)
      },
      {
        id: `history:${host.hostId}`,
        label: t('bots.offlineHosts.history', 'Bots on {{host}}', { host: host.label }),
        icon: History,
        navigates: true,
        group: host.hostId,
        closeBeforePress: true,
        onPress: () => setViewing(target)
      }
    ]
  })
  return (
    <>
      <ActionSheetModal
        visible={props.hosts !== null}
        centeredTitle
        title={t('bots.offlineHosts.title', 'Offline hosts')}
        message={t(
          'bots.offlineHosts.message',
          'Their bots show when they’re back. Remove a host that is gone for good.'
        )}
        actions={actions}
        onClose={props.onClose}
      />
      <MobileRemoveHostSheet host={removing} client={client} onClose={() => setRemoving(null)} />
      <MobileHostBotHistorySheet
        host={viewing}
        pairedHostId={viewing?.pairedHostId ?? props.pairedHostId ?? ''}
        onClose={() => setViewing(null)}
      />
    </>
  )
}

/** The sheet's open state: which line's hosts it lists. */
export function useOfflineBotHostsSheet() {
  const [hosts, setHosts] = useState<readonly OfflineBotHost[] | null>(null)
  return { hosts, open: setHosts, close: () => setHosts(null) }
}
