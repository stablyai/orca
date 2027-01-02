// Pure card-face state logic for a connected Feishu/Lark app row and detail page.
import { translate } from '@/i18n/i18n'
import type { BotLarkView } from '@/lib/bot-lark-state'
import type { BotLarkApp } from '#shared/bot-types'
import { larkAppOfKey, type ConnectorLarkAppStatus } from '#shared/connector-bot-lark-contract'
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '#shared/connectors/local-connector-host-contract'
import type { BotConnectorStatus } from '../connectors/bot-connector-row-parts'
import {
  connectorReconnectingStatus,
  localConnectorStartupError,
  localConnectorStartupStatus
} from '../connectors/bot-connector-status'

type LarkCardKind =
  | 'connected'
  | 'reconnecting'
  | 'pending-admin'
  | 'pending-enable'
  | 'missing-send-permission'
  | 'auth-error'
  | 'config-error'
  | 'credentials-unreadable'
  | 'host-start-failed'
  | 'failed-retrying'
  | 'disconnected'
  | 'pairing-needed'
  | 'loading'

type LarkCardFace = {
  kind: LarkCardKind
  description: string
  status: BotConnectorStatus | null
  overQuota?: boolean
  live: ConnectorLarkAppStatus | null
}

export function larkCardFace(app: BotLarkApp, view: BotLarkView): LarkCardFace {
  const fallbackDesc = app.botName || app.tenantName || app.appId
  const installedBy = app.ownerName
    ? translate('bots.lark.connection.installedBy', 'installed by {{name}}', {
        name: app.ownerName
      })
    : fallbackDesc

  if (view.status === 'loading') {
    return {
      kind: 'loading',
      description: installedBy,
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
      description: installedBy,
      live: null
    }
  }
  if (view.status !== 'ready') {
    return {
      kind: 'disconnected',
      description: installedBy,
      status: {
        label: translate('bots.lark.connection.disconnected', 'Disconnected'),
        tone: 'attention'
      },
      live: null
    }
  }
  const live = view.lark.apps.find((entry) => entry.appId === app.appId) ?? null
  // Its login is in a file that the host can fail to read while public apps work on.
  if (!live && larkAppOfKey(app.appId).serverAddress) {
    return {
      ...localConnectorStartupStatus(LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE),
      description: installedBy,
      live: null
    }
  }
  if (!live) {
    return {
      kind: 'disconnected',
      description: installedBy,
      status: {
        label: translate('bots.lark.connection.disconnected', 'Disconnected'),
        tone: 'attention'
      },
      live: null
    }
  }
  const ownerName = live.ownerName || app.ownerName
  const desc = ownerName
    ? translate('bots.lark.connection.installedBy', 'installed by {{name}}', {
        name: ownerName
      })
    : live.botName || app.botName || live.tenantName || app.tenantName || app.appId
  if (live.wsState === 'failed') {
    if (live.wsFailureReason === 'auth_error' || live.wsFailureReason === 'config_error') {
      return {
        kind: live.wsFailureReason === 'auth_error' ? 'auth-error' : 'config-error',
        description: desc,
        status: {
          label: translate('bots.lark.connection.disconnected', 'Disconnected'),
          tone: 'attention'
        },
        live
      }
    }
    return {
      kind: 'failed-retrying',
      description: desc,
      status: {
        label: translate('bots.lark.connection.disconnectedRetrying', 'Disconnected, retrying'),
        tone: 'neutral'
      },
      live
    }
  }
  if (live.wsState === 'disconnected') {
    return {
      kind: 'disconnected',
      description: desc,
      status: {
        label: translate('bots.lark.connection.disconnected', 'Disconnected'),
        tone: 'attention'
      },
      live
    }
  }
  if (live.wsState === 'reconnecting') {
    return {
      kind: 'reconnecting',
      description: desc,
      status: connectorReconnectingStatus(),
      live
    }
  }
  if (!live.ownerOpenId) {
    return {
      kind: 'pairing-needed',
      description: desc,
      status: {
        label: translate('bots.lark.connection.pairingNeeded', 'Pairing needed'),
        tone: 'attention'
      },
      live
    }
  }
  if (
    live.appEnabled === false ||
    (live.groupMsgStatus === 'pending_admin' && live.appEnabled !== true)
  ) {
    return {
      kind: 'pending-enable',
      description: desc,
      status: {
        label: translate('bots.lark.connection.appNotEnabled', 'App not enabled'),
        tone: 'attention'
      },
      live
    }
  }
  if (live.canSendReplies === false) {
    return {
      kind: 'missing-send-permission',
      description: desc,
      status: {
        label: translate('bots.lark.connection.cantSendReplies', 'Can’t send replies'),
        tone: 'attention'
      },
      live
    }
  }
  // Neutral: the owner can't fix a used-up plan here, so it stays out of Needs you.
  const { overQuota } = live
  const status: BotConnectorStatus | null = overQuota
    ? {
        label: translate('bots.lark.connection.cantSendReplies', 'Can’t send replies'),
        tone: 'neutral'
      }
    : null
  if (live.groupMsgStatus === 'pending_admin') {
    return { kind: 'pending-admin', description: desc, status, overQuota, live }
  }
  return { kind: 'connected', description: desc, status, overQuota, live }
}
