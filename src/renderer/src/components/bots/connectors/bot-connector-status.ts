// Shared live-connection status descriptors for local connector cards (Lark, Telegram).
import { translate } from '@/i18n/i18n'
import {
  isLocalConnectorHostFailureReason,
  LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE,
  type LocalConnectorHostFailureReason
} from '../../../../../shared/connectors/local-connector-host-contract'
import type { BotConnectorStatus } from './bot-connector-row-parts'

export function connectorReconnectingStatus(): BotConnectorStatus {
  return {
    label: translate('bots.connector.reconnecting', 'Reconnecting…'),
    tone: 'neutral'
  }
}

export function localConnectorStartupError(
  view: { status: string; error?: string } | null
): LocalConnectorHostFailureReason | undefined {
  return view?.status === 'failed' &&
    typeof view.error === 'string' &&
    isLocalConnectorHostFailureReason(view.error)
    ? view.error
    : undefined
}

export function localConnectorStartupStatus(reason: LocalConnectorHostFailureReason): {
  kind: 'credentials-unreadable' | 'host-start-failed'
  status: BotConnectorStatus
} {
  return reason === LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
    ? {
        kind: 'credentials-unreadable',
        status: {
          label: translate('bots.connector.credentialsUnreadable', 'Couldn’t read credentials'),
          tone: 'attention'
        }
      }
    : {
        kind: 'host-start-failed',
        status: {
          label: translate('bots.connector.failedToStart', 'Failed to start'),
          tone: 'attention'
        }
      }
}
