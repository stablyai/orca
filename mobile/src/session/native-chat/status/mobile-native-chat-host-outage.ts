import { Clock, Unplug, type LucideIcon } from 'lucide-react-native'
import type { MobileSessionGroups } from '../../mobile-session-groups'
import { formatOfflineAsOfTime } from '../../../components/host-connection/offline-as-of-time'
import { useRedial } from '../../../components/host-connection/use-redial'
import { useMobileUiLocale } from '../../../i18n/use-mobile-translation'
import { useRouteHandoff } from '../../../navigation/route-handoff'
import {
  isComputerOff,
  isConnectionOutage,
  verdictDisplayLabel,
  type ConnectionVerdict
} from '../../../transport/connection/connection-health'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { ServerHostDesktopReach } from '../../../worktree/execution-hosts/server-host-health'
import { translate, type Translate } from '../../../i18n/mobile-i18n'
import type { MobileNativeChatStateCardAction } from './MobileNativeChatStateCard'

/** What the card above the message box says of the chat's host, with Reconnect only when redialing can help. */
export type MobileNativeChatHostOutage = {
  text: string
  /** A cloud with a line through it unless given. */
  icon?: LucideIcon
  /** In place of Reconnect. */
  action?: MobileNativeChatStateCardAction
  onReconnect?: () => void
  /** Sends still go (held for the host), so the card shows over an open composer too. */
  holdsSends?: true
  /** The text says that a waiting message sends by itself, so its row need not. */
  tellsSends?: true
}

/** Name the link that is down: the paired desktop, or the server behind it that the phone cannot start or redial. */
export function mobileNativeChatHostOutage(
  args: {
    pairedHostState: ConnectionState
    /** The session's verdict, which reads the paired desktop link whenever that link is down. */
    pairedVerdict: ConnectionVerdict
    hostName: string
    /** The session header's Reconnect when it offers one, so the composer offers the same. */
    reconnect: (() => void) | null
    server?: {
      state: ConnectionState
      name?: string | null
      desktopReach?: ServerHostDesktopReach
    }
  },
  t: Translate = translate
): MobileNativeChatHostOutage | null {
  const linkText = (host: string, offline: boolean): string =>
    offline
      ? t('connection.connectionHealth.hostOffline', '{{host}} is offline', { host })
      : t('chat.hostOutage.reconnecting', '{{hostName}} is reconnecting…', { hostName: host })
  const { pairedVerdict: verdict } = args
  if (args.pairedHostState !== 'connected') {
    if (verdict.kind === 'auth-failed') {
      return { text: verdict.label }
    }
    const offline = isConnectionOutage(verdict)
    // Relay named a cause other than the desktop being off (signed out, refused, unreachable): say that.
    if (offline && verdict.relay !== undefined && verdict.relay !== 'host-offline') {
      const text = verdictDisplayLabel(verdict, t)
      return args.reconnect ? { text, onReconnect: args.reconnect } : { text }
    }
    const text = linkText(args.hostName, offline)
    return offline && args.reconnect ? { text, onReconnect: args.reconnect } : { text }
  }
  const { server } = args
  if (!server || server.state === 'connected') {
    return null
  }
  const hostName = server.name || t('chat.hostOutage.server', 'The server')
  // Why no action: a phone never starts or redials the desktop's servers.
  switch (server.desktopReach) {
    case 'stopped':
      return {
        text: t('chat.hostOutage.stopped', '{{hostName}} is stopped. Start it on your computer.', {
          hostName
        })
      }
    case 'unavailable':
      return {
        text: t(
          'chat.hostOutage.unavailable',
          "{{hostName}} isn't available from your phone. Open one of its projects on your computer.",
          { hostName }
        )
      }
    case undefined:
      return { text: linkText(hostName, server.state === 'disconnected') }
  }
}

export type MobileNativeChatHostOutageSession = Pick<
  MobileSessionGroups,
  'route' | 'connection' | 'nativeChat' | 'presentation'
>

/** What the chat's link means for the message; the header over the chat has the state in a word. */
export function useMobileSessionNativeChatHostOutage(
  { route, connection, nativeChat, presentation }: MobileNativeChatHostOutageSession,
  hostName: string,
  t: Translate
): MobileNativeChatHostOutage | null {
  const locale = useMobileUiLocale()
  const router = useRouteHandoff()
  const { redialing, redial } = useRedial(() => void connection.forceReconnectHost(route.hostId))
  const { connectionVerdict: verdict, presentedConnState, showConnectionRetry } = presentation
  const outage = isConnectionOutage(verdict)
  if (verdict.kind === 'auth-failed') {
    return {
      icon: Unplug,
      text: t('chat.stateCard.unpaired', '{{host}} no longer accepts this phone.', {
        host: hostName || t('connection.connectionHealth.hostFallback', 'Host')
      }),
      action: {
        label: t('components.desktopLinkPairing.repair', 'Pair again'),
        onPress: () => router.push('/pair-scan')
      }
    }
  }
  if (presentation.hostRequestStalled && presentedConnState === 'connected' && !outage) {
    const text = t('common.waitingForHost', 'Waiting for your computer…')
    return { icon: Clock, text, holdsSends: true }
  }
  // A first connect or a drop in its calm window may just succeed.
  if (
    nativeChat.nativeChatOverlayInputLockReason !== 'disconnected' ||
    (!outage &&
      !showConnectionRetry &&
      (presentedConnState === 'connected' || connection.lastConnectedAt === null))
  ) {
    return null
  }
  if (connection.pairedHostState !== 'connected') {
    const { savedAt } = nativeChat.nativeChatController.nativeChatSession
    const says = [
      // The header says Offline; being off is all there is to say of a computer that is off.
      outage && !isComputerOff(verdict) ? verdictDisplayLabel(verdict, t) : null,
      outage && savedAt != null
        ? t('chat.stateCard.savedAt', 'Chat from {{time}}', {
            time: formatOfflineAsOfTime(savedAt, t, locale)
          })
        : null,
      hostName
        ? t('chat.offlineQueue.waitingFor', 'Sends when {{host}} is back', { host: hostName })
        : t('chat.offlineQueue.waiting', 'Sends when the desktop is back')
    ]
    return {
      text: says
        .filter((text) => text !== null)
        .map((text) => t('chat.stateCard.sentence', '{{text}}. ', { text }))
        .join('')
        // A time that ends in an abbreviation ("2:30 p. m.") already closes its sentence.
        .replace(/\.\./g, '.')
        .trim(),
      tellsSends: true,
      ...(showConnectionRetry
        ? {
            action: {
              label: t('common.offline.reconnect', 'Reconnect'),
              onPress: redial,
              disabled: redialing
            }
          }
        : {})
    }
  }
  return mobileNativeChatHostOutage(
    {
      pairedHostState: connection.pairedHostState,
      pairedVerdict: verdict,
      hostName,
      reconnect: null,
      server: connection.workspaceServer
    },
    t
  )
}
