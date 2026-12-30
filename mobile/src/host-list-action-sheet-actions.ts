import { Activity, Edit3, PowerOff, RefreshCw } from 'lucide-react-native'
import type { ActionSheetAction } from './components/sheets/ActionSheetModal'
import type { ConnectionState } from './transport/connection/connection-state'
import type { HostProfile } from './host-catalog/host-profile'
import type { Translate } from './i18n/mobile-i18n'

// Defer navigation and new drawers until this native Modal unmounts; presenting into a live one freezes iOS (#8791).
export function getHostListActionSheetActions(args: {
  host: HostProfile | null
  state: ConnectionState
  hasEverConnected: boolean
  onDismiss: () => void
  onReconnect: (hostId: string) => void
  onDisconnect: (hostId: string) => void
  onDiagnostics: (hostId: string) => void
  onEdit: (hostId: string) => void
  /** None for a computer that is on the account. */
  onRemove: ((host: HostProfile) => void) | undefined
  t: Translate
}): ActionSheetAction[] {
  const { host, onRemove, t } = args
  if (!host) {
    return []
  }
  const isLive =
    args.state === 'connected' ||
    args.state === 'connecting' ||
    args.state === 'handshaking' ||
    args.state === 'reconnecting'

  return [
    {
      id: 'connect',
      label:
        args.hasEverConnected && isLive
          ? t('hostScreen.hostListActionSheetActions.reconnect', 'Reconnect')
          : t('hostScreen.hostListActionSheetActions.connect', 'Connect'),
      icon: RefreshCw,
      // One from the sign-in may have to be paired anew, on a page of its own.
      closeBeforePress: host.openedBy !== undefined,
      onPress: () => {
        args.onDismiss()
        args.onReconnect(host.id)
      }
    },
    ...(isLive
      ? [
          {
            id: 'disconnect',
            label: t('hostScreen.hostListActionSheetActions.disconnect', 'Disconnect'),
            icon: PowerOff,
            onPress: () => {
              args.onDismiss()
              args.onDisconnect(host.id)
            }
          }
        ]
      : []),
    hostDiagnosticsAction(() => args.onDiagnostics(host.id), t),
    hostEditAction(() => {
      args.onDismiss()
      args.onEdit(host.id)
    }, t),
    ...(onRemove
      ? [
          {
            id: 'remove',
            label: t('common.remove', 'Remove'),
            destructive: true,
            closeBeforePress: true,
            onPress: () => onRemove(host)
          }
        ]
      : [])
  ]
}

// Shared with the host screen's ⋯ menu; each runs once the sheet or menu it sits in has closed.
export function hostDiagnosticsAction(onPress: () => void, t: Translate): ActionSheetAction {
  return {
    id: 'networkDiagnostics',
    label: t('hostScreen.hostListActionSheetActions.networkDiagnostics', 'Network diagnostics'),
    icon: Activity,
    closeBeforePress: true,
    onPress
  }
}

export function hostEditAction(onPress: () => void, t: Translate): ActionSheetAction {
  return {
    id: 'editHost',
    label: t('hostScreen.hostListActionSheetActions.editComputer', 'Edit computer'),
    icon: Edit3,
    closeBeforePress: true,
    onPress
  }
}
