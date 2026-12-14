// Pure card-face state for a connected DingTalk robot's row and detail page.
import { translate } from '@/i18n/i18n'
import type { BotDingTalkView } from '@/lib/bot-dingtalk-state'
import type { BotDingTalkApp } from '../../../../../shared/bot-types'
import type { ConnectorDingTalkAppStatus } from '../../../../../shared/connector-bot-dingtalk-contract'
import type { BotConnectorStatus } from '../bot-connector-row-parts'
import {
  connectorReconnectingStatus,
  localConnectorStartupError,
  localConnectorStartupStatus
} from '../bot-connector-status'

export type DingTalkCardKind =
  | 'connected'
  | 'reconnecting'
  | 'auth-error'
  | 'credentials-unreadable'
  | 'host-start-failed'
  | 'failed-retrying'
  | 'disconnected'
  | 'pairing-needed'
  | 'loading'

export type DingTalkCardFace = {
  kind: DingTalkCardKind
  description: string
  status: BotConnectorStatus | null
  live: ConnectorDingTalkAppStatus | null
}

const disconnected = (): BotConnectorStatus => ({
  label: translate('bots.dingtalk.connection.disconnected', 'Disconnected'),
  tone: 'attention'
})

export function dingtalkCardFace(app: BotDingTalkApp, view: BotDingTalkView): DingTalkCardFace {
  const describe = (owner?: string, robot?: string) =>
    owner
      ? translate('bots.dingtalk.connection.pairedWith', 'paired with {{name}}', { name: owner })
      : robot || app.robotName || app.clientId
  if (view.status === 'loading') {
    return {
      kind: 'loading',
      description: describe(app.ownerName),
      status: {
        label: translate('settings.bots.discordStatus.checking', 'Checking'),
        tone: 'neutral'
      },
      live: null
    }
  }
  const startupError = localConnectorStartupError(view)
  if (startupError) {
    return {
      ...localConnectorStartupStatus(startupError),
      description: describe(app.ownerName),
      live: null
    }
  }
  const live =
    view.status === 'ready'
      ? (view.dingtalk.apps.find((entry) => entry.clientId === app.clientId) ?? null)
      : null
  if (!live) {
    return {
      kind: 'disconnected',
      description: describe(app.ownerName),
      status: disconnected(),
      live: null
    }
  }
  const description = describe(live.ownerName || app.ownerName, live.robotName)
  if (live.streamState === 'failed') {
    return live.streamFailureReason === 'auth_error'
      ? { kind: 'auth-error', description, status: disconnected(), live }
      : {
          kind: 'failed-retrying',
          description,
          status: {
            label: translate('bots.dingtalk.connection.retrying', 'Disconnected, retrying'),
            tone: 'neutral'
          },
          live
        }
  }
  if (live.streamState === 'disconnected') {
    return { kind: 'disconnected', description, status: disconnected(), live }
  }
  if (live.streamState === 'reconnecting') {
    return { kind: 'reconnecting', description, status: connectorReconnectingStatus(), live }
  }
  if (!live.ownerStaffId) {
    return {
      kind: 'pairing-needed',
      description,
      status: {
        label: translate('bots.dingtalk.connection.pairingNeeded', 'Pairing needed'),
        tone: 'attention'
      },
      live
    }
  }
  return { kind: 'connected', description, status: null, live }
}
