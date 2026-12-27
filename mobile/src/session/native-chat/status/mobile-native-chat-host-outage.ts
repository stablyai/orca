import type { MobileSessionGroups } from '../../mobile-session-groups'
import {
  isConnectionOutage,
  verdictDisplayLabel,
  type ConnectionVerdict
} from '../../../transport/connection/connection-health'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { ServerHostDesktopReach } from '../../../worktree/execution-hosts/server-host-health'
import { translate, type Translate } from '../../../i18n/mobile-i18n'
import { useMobileUiLocale } from '../../../i18n/use-mobile-translation'
import { formatOfflineAsOfTime } from '../../../components/host-connection/offline-as-of-time'
import type { SupportedUiLocale } from '../../../../../src/shared/i18n/ui-locale'

/** The composer's status line while the chat's host is out, with Reconnect only when redialing can help. */
export type MobileNativeChatHostOutage = {
  text: string
  onReconnect?: () => void
  /** Sends still go (held for the host), so the line shows over an open composer too. */
  holdsSends?: true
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
    /** Before this page's first connect (a relaunch), the header covers connecting until an offline verdict. */
    neverConnected?: boolean
    /** When the chat on screen was saved, while it is a stored copy no read has confirmed. */
    savedAt?: { at: number; locale: SupportedUiLocale } | null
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
  const { pairedVerdict: verdict, savedAt } = args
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
    if (!offline && args.neverConnected) {
      return null
    }
    const text =
      offline && savedAt != null
        ? t('chat.hostOutage.offlineAsOf', '{{host}} is offline · as of {{time}}', {
            host: args.hostName,
            time: formatOfflineAsOfTime(savedAt.at, t, savedAt.locale)
          })
        : linkText(args.hostName, offline)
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

/** A session chat's outage line, shown only while its composer is locked for a lost link. */
export function useMobileSessionNativeChatHostOutage(
  {
    route,
    connection,
    nativeChat,
    presentation
  }: Pick<MobileSessionGroups, 'route' | 'connection' | 'nativeChat' | 'presentation'>,
  hostName: string,
  t: Translate
): MobileNativeChatHostOutage | null {
  const locale = useMobileUiLocale()
  const { hostId } = route
  const { forceReconnectHost: forceReconnect } = connection
  const savedAt = nativeChat.nativeChatController.nativeChatSession.savedAt
  if (nativeChat.nativeChatOverlayInputLockReason !== 'disconnected') {
    return null
  }
  // Hide transient self-healing drops during the calm window; escalated verdicts and auth failures still show at once.
  if (
    presentation.presentedConnState === 'connected' &&
    !isConnectionOutage(presentation.connectionVerdict) &&
    presentation.connectionVerdict.kind !== 'auth-failed'
  ) {
    return null
  }
  return mobileNativeChatHostOutage(
    {
      pairedHostState: connection.pairedHostState,
      pairedVerdict: presentation.connectionVerdict,
      hostName,
      reconnect:
        presentation.showConnectionRetry && hostId && forceReconnect
          ? () => void forceReconnect(hostId)
          : null,
      neverConnected: connection.lastConnectedAt === null,
      savedAt: savedAt == null ? null : { at: savedAt, locale },
      server: connection.workspaceServer
    },
    t
  )
}
