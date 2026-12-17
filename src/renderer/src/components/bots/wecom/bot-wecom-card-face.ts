// Pure card-face state logic for a WeCom bot row: what it says, and what the owner can do next.
import { translate } from '@/i18n/i18n'
import type { BotWeComView } from '@/lib/bot-wecom-state'
import type { BotWeComLink } from '../../../../../shared/bot-types'
import type { ConnectorWeComBotStatus } from '../../../../../shared/connector-bot-wecom-contract'
import type { BotConnectorStatus } from '../bot-connector-row-parts'
import {
  connectorReconnectingStatus,
  localConnectorStartupError,
  localConnectorStartupStatus
} from '../bot-connector-status'

export type WeComCardKind =
  | 'off'
  | 'connected'
  | 'reconnecting'
  | 'taken-over'
  | 'auth-error'
  | 'unpaired'
  | 'disconnected'
  | 'credentials-unreadable'
  | 'host-start-failed'
  | 'loading'

export type WeComCardFace = {
  kind: WeComCardKind
  /** What the row says under the name: the BotID, or who paired it. */
  description: string
  status: BotConnectorStatus | null
  live: ConnectorWeComBotStatus | null
  /** Shown until an owner pairs: it is the only way to become the owner. */
  pairingCode: string | null
  /** One line about what to do, only when something needs the owner. */
  hint: string | null
}

// Read through `translate` inside the face: a module-scope call would freeze the startup locale.
const takenOverHint = (): string =>
  translate(
    'bots.wecom.card.takenOverHint',
    'Another copy of Orca (or another app) connected this WeCom bot, so this computer stopped competing for it. Keep the connector in one place, then click Reconnect here to take it back.'
  )

const authErrorHint = (): string =>
  translate(
    'bots.wecom.card.authErrorHint',
    'WeCom refused the BotID or Secret. Copy them again from the bot’s API settings, then paste them here.'
  )

export function weComCardFace(link: BotWeComLink, view: BotWeComView): WeComCardFace {
  const startupError = localConnectorStartupError(view)
  const live =
    view.status === 'ready'
      ? (view.wecom.bots.find((bot) => bot.wecomBotId === link.wecomBotId) ?? null)
      : null
  // The owner is confirmed by the WeCom user id it paired with; a display name is only ever a nicety.
  const owner = live ? live.ownerWecomUserId : link.ownerWecomUserId
  const ownerLabel = live?.ownerName ?? link.ownerName ?? owner
  const description =
    owner && ownerLabel
      ? translate('bots.wecom.card.descriptionPaired', '{{botId}} · owner {{owner}}', {
          botId: link.wecomBotId,
          owner: ownerLabel
        })
      : translate('bots.wecom.card.description', '{{botId}} · not paired yet', {
          botId: link.wecomBotId
        })
  const pairingCode = live?.pairingCode ?? null

  if (view.status === 'off') {
    return {
      kind: 'off',
      description,
      live: null,
      pairingCode: null,
      hint: null,
      status: { label: translate('bots.settingsPage.off', 'Off'), tone: 'neutral' }
    }
  }
  if (view.status === 'loading') {
    return {
      kind: 'loading',
      description,
      status: {
        label: translate('settings.bots.discordStatus.checking', 'Checking'),
        tone: 'neutral'
      },
      live: null,
      pairingCode,
      hint: null
    }
  }
  if (startupError) {
    return {
      ...localConnectorStartupStatus(startupError),
      description,
      live,
      pairingCode,
      hint: null
    }
  }
  if (live?.failureReason === 'takeover' || live?.connectionState === 'taken_over') {
    return {
      kind: 'taken-over',
      description,
      status: {
        label: translate('bots.wecom.card.takenOver', 'Connected elsewhere'),
        tone: 'warning'
      },
      live,
      pairingCode,
      hint: takenOverHint()
    }
  }
  if (live?.failureReason === 'auth_error') {
    return {
      kind: 'auth-error',
      description,
      status: {
        label: translate('bots.wecom.card.authError', 'Credential refused'),
        tone: 'attention'
      },
      live,
      pairingCode,
      hint: authErrorHint()
    }
  }
  if (!live || live.connectionState === 'disconnected' || live.connectionState === 'failed') {
    return {
      kind: 'disconnected',
      description,
      status: {
        label: translate('bots.wecom.card.disconnected', 'Disconnected'),
        tone: 'attention'
      },
      live,
      pairingCode,
      hint: null
    }
  }
  if (!live.ownerWecomUserId) {
    return {
      kind: 'unpaired',
      description,
      status: {
        label: translate('bots.wecom.card.awaitingPairing', 'Waiting for owner'),
        tone: 'neutral'
      },
      live,
      pairingCode,
      hint: pairingCode
        ? translate(
            'bots.wecom.card.pairingHintCode',
            'Send “pair {{code}}” to the bot in a WeCom direct message to become its owner.',
            { code: pairingCode }
          )
        : null
    }
  }
  if (live.connectionState === 'connecting' || live.connectionState === 'reconnecting') {
    return {
      kind: 'reconnecting',
      description,
      status: connectorReconnectingStatus(),
      live,
      pairingCode,
      hint: null
    }
  }
  return {
    kind: 'connected',
    description,
    status: {
      label: translate('bots.wecom.card.connected', 'Connected'),
      tone: 'connected'
    },
    live,
    pairingCode,
    hint: null
  }
}

/** A card action's busy/error handling, outside the component so the compiler never sees a finally. */
export async function runWeComCardAction(params: {
  setBusy: (busy: boolean) => void
  setError: (message: string | null) => void
  failureMessage: string
  work: () => Promise<{ ok: boolean; error?: string }>
}): Promise<boolean> {
  params.setBusy(true)
  params.setError(null)
  const result = await params.work().catch(() => null)
  params.setBusy(false)
  if (!result) {
    params.setError(params.failureMessage)
    return false
  }
  if (!result.ok) {
    params.setError(
      result.error === 'wecom_saved_not_started'
        ? translate(
            'bots.wecom.card.savedOffline',
            'Saved, but the connection did not start. Enable WeCom and reconnect.'
          )
        : (result.error ?? params.failureMessage)
    )
    return false
  }
  return true
}
