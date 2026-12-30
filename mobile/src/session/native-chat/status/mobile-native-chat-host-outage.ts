import type { MobileSessionGroups } from '../../mobile-session-groups'
import {
  isConnectionOutage,
  verdictDisplayLabel,
  type ConnectionVerdict
} from '../../../transport/connection/connection-health'
import { sessionRetryAvailable } from '../../session-connection-verdict'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { ServerHostDesktopReach } from '../../../worktree/execution-hosts/server-host-health'
import { translate, type Translate } from '../../../i18n/mobile-i18n'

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

/** What a lost link means for the message; the header over the chat names the outage. */
export function useMobileSessionNativeChatHostOutage(
  { route, connection, nativeChat, presentation }: MobileNativeChatHostOutageSession,
  hostName: string,
  t: Translate
): MobileNativeChatHostOutage | null {
  if (nativeChat.nativeChatOverlayInputLockReason !== 'disconnected') {
    return null
  }
  const { connectionVerdict: verdict, presentedConnState } = presentation
  // A first connect or a drop in its calm window may just succeed, and a refused pairing brings nothing back.
  if (
    verdict.kind === 'auth-failed' ||
    (!isConnectionOutage(verdict) &&
      (presentedConnState === 'connected' || connection.lastConnectedAt === null))
  ) {
    return null
  }
  if (connection.pairedHostState !== 'connected') {
    const { forceReconnectHost, pairedHostClient } = connection
    // A page in the app shell doesn't own the connection and can only nudge it.
    const onReconnect = forceReconnectHost
      ? () => void forceReconnectHost(route.hostId)
      : () => pairedHostClient?.notifyForeground('app-resume')
    return {
      text: hostName
        ? t('chat.offlineQueue.waitingFor', 'Sends when {{host}} is back', { host: hostName })
        : t('chat.offlineQueue.waiting', 'Sends when the desktop is back'),
      ...(sessionRetryAvailable(verdict, true) ? { onReconnect } : {})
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
