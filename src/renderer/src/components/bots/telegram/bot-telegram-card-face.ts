// Pure card-face state logic for a connected Telegram bot row and detail page.
import { translate } from '@/i18n/i18n'
import type { BotTelegramView } from '@/lib/bot-telegram-state'
import type { BotTelegramLink } from '../../../../../shared/bot-types'
import type { ConnectorTelegramBotStatus } from '../../../../../shared/connector-bot-telegram-contract'
import type { BotConnectorStatus } from '../connectors/bot-connector-row-parts'
import {
  connectorReconnectingStatus,
  localConnectorStartupError,
  localConnectorStartupStatus
} from '../connectors/bot-connector-status'
import { formatTelegramOwnerLabel } from './telegram-setup-step'

export type TelegramCardKind =
  | 'connected'
  | 'reconnecting'
  | 'privacy-on'
  | 'conflict'
  | 'auth-error'
  | 'credentials-unreadable'
  | 'host-start-failed'
  | 'unclaimed'
  | 'disconnected'
  | 'loading'

export type TelegramCardFace = {
  kind: TelegramCardKind
  handle: string
  description: string
  status: BotConnectorStatus | null
  live: ConnectorTelegramBotStatus | null
}

function installedByLine(
  info: { ownerName?: string; ownerUsername?: string },
  fallback: string
): string {
  if (!info.ownerName && !info.ownerUsername) {
    return fallback
  }
  return translate('bots.telegram.card.installedBy', 'installed by {{owner}}', {
    owner: formatTelegramOwnerLabel(info)
  })
}

export function telegramCardFace(link: BotTelegramLink, view: BotTelegramView): TelegramCardFace {
  const handle = `@${link.botUsername.replace(/^@+/, '')}`
  const baseDesc = installedByLine(link, handle)

  if (view.status === 'loading') {
    return {
      kind: 'loading',
      handle,
      description: baseDesc,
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
      handle,
      description: baseDesc,
      live: null
    }
  }
  if (view.status !== 'ready') {
    return {
      kind: 'disconnected',
      handle,
      description: baseDesc,
      status: {
        label: translate('bots.telegram.card.disconnected', 'Disconnected'),
        tone: 'attention'
      },
      live: null
    }
  }
  const live = view.telegram.bots.find((b) => b.telegramBotId === link.telegramBotId) ?? null
  if (!live) {
    return {
      kind: 'disconnected',
      handle,
      description: baseDesc,
      status: {
        label: translate('bots.telegram.card.disconnected', 'Disconnected'),
        tone: 'attention'
      },
      live: null
    }
  }
  const description = installedByLine(live, baseDesc)
  if (live.pollState === 'conflict') {
    return {
      kind: 'conflict',
      handle,
      description,
      status: {
        label: translate('bots.telegram.card.conflict', 'Polling conflict'),
        tone: 'attention'
      },
      live
    }
  }
  if (live.pollState === 'auth_error') {
    return {
      kind: 'auth-error',
      handle,
      description,
      status: {
        label: translate('bots.telegram.card.tokenRejected', 'Token rejected'),
        tone: 'attention'
      },
      live
    }
  }
  if (live.pollState === 'disconnected' || live.pollState === 'failed') {
    return {
      kind: 'disconnected',
      handle,
      description,
      status: {
        label: translate('bots.telegram.card.disconnected', 'Disconnected'),
        tone: 'attention'
      },
      live
    }
  }
  // Connected by token and nobody has sent its pair code yet: it answers no one.
  if (!live.ownerTelegramUserId) {
    return {
      kind: 'unclaimed',
      handle,
      description,
      status: {
        label: translate('bots.telegram.card.waitingForPairCode', 'Waiting for the pair code'),
        tone: 'attention'
      },
      live
    }
  }
  if (live.pollState === 'reconnecting') {
    return {
      kind: 'reconnecting',
      handle,
      description,
      status: connectorReconnectingStatus(),
      live
    }
  }
  if (live.canReadAllGroupMessages === false) {
    return {
      kind: 'privacy-on',
      handle,
      description,
      status: {
        label: translate('bots.telegram.card.privacyOn', 'Group privacy is on'),
        tone: 'warning',
        listOnly: true
      },
      live
    }
  }
  return { kind: 'connected', handle, description, status: null, live }
}
