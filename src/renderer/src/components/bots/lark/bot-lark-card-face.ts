// Pure card-face state logic for a connected Feishu/Lark app row and detail page.
import { translate } from '@/i18n/i18n'
import type { BotLarkView } from '@/lib/bot-lark-state'
import type { BotLarkApp } from '../../../../../shared/bot-types'
import type { ConnectorLarkAppStatus } from '../../../../../shared/connector-bot-lark-contract'
import type { BotConnectorStatus } from '../bot-connector-row-parts'
import {
  connectorReconnectingStatus,
  localConnectorStartupError,
  localConnectorStartupStatus
} from '../bot-connector-status'

export type LarkCardKind =
  | 'connected'
  | 'reconnecting'
  | 'pending-admin'
  | 'pending-enable'
  | 'auth-error'
  | 'credentials-unreadable'
  | 'host-start-failed'
  | 'failed-retrying'
  | 'disconnected'
  | 'pairing-needed'
  | 'loading'

export type LarkCardFace = {
  kind: LarkCardKind
  description: string
  status: BotConnectorStatus | null
  live: ConnectorLarkAppStatus | null
}

/** The status of a Lark app that cannot take messages yet: a version release, or admin approval. */
export const larkPendingLabel = (): string =>
  translate('bots.lark.connection.appNotEnabled', 'App not enabled')

export const larkPendingAdminLabel = (): string =>
  translate('bots.lark.connection.pendingAdmin', 'Pending admin approval')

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
    if (live.wsFailureReason === 'auth_error') {
      return {
        kind: 'auth-error',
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
  // An unpublished version blocks every message, so publishing guidance comes before pairing: asking
  // someone to DM an app that cannot receive messages is a dead end.
  if (
    live.appEnabled === false ||
    (live.groupMsgStatus === 'pending_admin' && live.appEnabled !== true)
  ) {
    return {
      kind: 'pending-enable',
      description: desc,
      status: { label: larkPendingLabel(), tone: 'attention' },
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
  // The app takes messages; only unmentioned group follow-ups wait for an approval it may not even need.
  if (live.groupMsgStatus === 'pending_admin') {
    return { kind: 'pending-admin', description: desc, status: null, live }
  }
  return { kind: 'connected', description: desc, status: null, live }
}
