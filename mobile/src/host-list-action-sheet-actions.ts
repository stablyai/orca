import { Activity, Edit3, PowerOff, RefreshCw, SquareTerminal } from 'lucide-react-native'
import type { ExecutionHostId } from '../../src/shared/execution-host/execution-host'
import type { ActionSheetAction } from './components/sheets/ActionSheetModal'
import type { ConnectionState } from './transport/connection/connection-state'
import type { HostProfile } from './host-catalog/host-profile'
import type { Translate } from './i18n/mobile-i18n'
import type { HostStatusReply } from './transport/hosts/host-status-reply-schema'

/** Whether a machine can open a Floating Workspace shell (its floatingTerminalEnabled setting does not matter);
 *  pending until its status.get answers. */
export type HostFloatingWorkspaceSupport = 'supported' | 'unsupported' | 'pending'

/** A runtime opens the floating selector whatever its floatingTerminalEnabled setting (terminal-workspace-scope.ts
 *  never reads it); only a host from before mobile Floating Workspace access (#8405), whose status lacks the field,
 *  cannot. */
export function floatingWorkspaceSupportFromStatus(
  status: Pick<HostStatusReply, 'floatingWorkspaceEnabled'> | null | undefined
): HostFloatingWorkspaceSupport {
  return typeof status?.floatingWorkspaceEnabled === 'boolean' ? 'supported' : 'unsupported'
}

/** A server the paired host relays the phone to, as its long-press sheet lists it. */
export type HostListRelayServer = {
  hostId: `runtime:${string}`
  label: string
  relay: 'ready' | 'update-needed'
  floatingWorkspace: HostFloatingWorkspaceSupport
}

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
  floatingWorkspace?: HostFloatingWorkspaceSupport
  relayServers?: readonly HostListRelayServer[]
  onOpenTerminal?: (hostId: string, executionHost?: ExecutionHostId) => void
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
    ...hostOpenTerminalActions({ ...args, host }),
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

// Shown first: a plain shell on this machine, then one per relayed server, in each machine's Floating Workspace.
function hostOpenTerminalActions(args: {
  host: HostProfile
  state: ConnectionState
  floatingWorkspace?: HostFloatingWorkspaceSupport
  relayServers?: readonly HostListRelayServer[]
  onOpenTerminal?: (hostId: string, executionHost?: ExecutionHostId) => void
  t: Translate
}): ActionSheetAction[] {
  const { host, onOpenTerminal, t } = args
  if (!onOpenTerminal) {
    return []
  }
  const floatingWorkspace = args.floatingWorkspace ?? 'unsupported'
  const relayServers = args.relayServers ?? []
  const connected = args.state === 'connected'
  const actions: ActionSheetAction[] = []
  if (!connected || floatingWorkspace !== 'unsupported') {
    actions.push({
      id: 'openTerminal',
      label: t('hostScreen.hostListActionSheetActions.openTerminal', 'Open terminal'),
      icon: SquareTerminal,
      closeBeforePress: true,
      disabled: !connected || floatingWorkspace === 'pending',
      loading: connected && floatingWorkspace === 'pending',
      ...(connected
        ? {}
        : {
            hint: t(
              'hostScreen.hostListActionSheetActions.connectToOpenTerminal',
              'Connect to open a terminal'
            )
          }),
      onPress: () => onOpenTerminal(host.id)
    })
  }
  if (!connected) {
    return actions
  }
  for (const server of relayServers) {
    if (server.relay === 'ready' && server.floatingWorkspace === 'unsupported') {
      continue
    }
    const updateNeeded = server.relay === 'update-needed'
    actions.push({
      id: `openTerminal:${server.hostId}`,
      label: t(
        'hostScreen.hostListActionSheetActions.openTerminalOn',
        'Open terminal on {{server}}',
        {
          server: server.label
        }
      ),
      icon: SquareTerminal,
      closeBeforePress: true,
      disabled: updateNeeded || server.floatingWorkspace === 'pending',
      loading: !updateNeeded && server.floatingWorkspace === 'pending',
      ...(updateNeeded
        ? {
            hint: t(
              'hostScreen.hostListActionSheetActions.updateServerToOpenTerminal',
              'Update {{server}} to open a terminal',
              { server: server.label }
            )
          }
        : {}),
      onPress: () => onOpenTerminal(host.id, server.hostId)
    })
  }
  return actions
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
