// Pure card-face state logic for a connected WeCom Smart Bot row.
import { translate } from '@/i18n/i18n'
import type { BotWeComView } from '@/lib/bot-wecom-state'
import type { BotWeComLink } from '#shared/bot-types'
import type { ConnectorWeComBotStatus } from '#shared/connector-bot-wecom-contract'
import type { BotConnectorStatus } from '../connectors/bot-connector-row-parts'

export type WeComCardKind =
  | 'connected'
  | 'connecting'
  | 'reconnecting'
  | 'disconnected'
  | 'paused'
  | 'auth-error'
  | 'unclaimed'
  | 'loading'

export type WeComCardFace = {
  kind: WeComCardKind
  wecomBotId: string
  shortId: string
  title: string
  description: string
  status: BotConnectorStatus | null
  live: ConnectorWeComBotStatus | null
}

export function wecomCardFace(
  link: Pick<BotWeComLink, 'wecomBotId' | 'botName' | 'ownerName'>,
  view: BotWeComView
): WeComCardFace {
  const wecomBotId = link.wecomBotId
  const shortId =
    wecomBotId.length > 8 ? `${wecomBotId.slice(0, 4)}…${wecomBotId.slice(-4)}` : wecomBotId
  const live =
    view.status === 'ready'
      ? (view.wecom.bots.find((b) => b.wecomBotId === wecomBotId) ?? null)
      : null
  const ownerName = live?.ownerName || link.ownerName
  const botName = live?.botName || link.botName
  const service = translate('bots.wecom.serviceName', 'WeCom')
  const title = botName ? `${service} · ${botName}` : `${service} · ${shortId}`
  const fallbackDesc = ownerName
    ? translate('bots.wecom.card.ownerLine', 'Owner: {{name}}', { name: ownerName })
    : translate('bots.wecom.card.botIdLine', 'BotID {{id}}', { id: shortId })

  if (view.status === 'loading') {
    return {
      kind: 'loading',
      wecomBotId,
      shortId,
      title,
      description: fallbackDesc,
      status: {
        label: translate('settings.bots.discordStatus.checking', 'Checking'),
        tone: 'neutral'
      },
      live: null
    }
  }
  if (!live || view.status !== 'ready') {
    return {
      kind: 'disconnected',
      wecomBotId,
      shortId,
      title,
      description: fallbackDesc,
      status: {
        label: translate('bots.wecom.card.stateDisconnected', 'Disconnected'),
        tone: 'attention'
      },
      live
    }
  }
  const desc = live.ownerName
    ? translate('bots.wecom.card.ownerLine', 'Owner: {{name}}', { name: live.ownerName })
    : translate('bots.wecom.card.botIdLine', 'BotID {{id}}', { id: shortId })

  switch (live.connectionState) {
    case 'connected':
      return live.ownerWeComUserId
        ? { kind: 'connected', wecomBotId, shortId, title, description: desc, status: null, live }
        : {
            kind: 'unclaimed',
            wecomBotId,
            shortId,
            title,
            description: desc,
            status: {
              label: translate('bots.wecom.card.pairingNeeded', 'Pairing needed'),
              tone: 'attention'
            },
            live
          }
    case 'connecting':
      return {
        kind: 'connecting',
        wecomBotId,
        shortId,
        title,
        description: desc,
        status: {
          label: translate('bots.wecom.card.stateConnecting', 'Connecting…'),
          tone: 'neutral'
        },
        live
      }
    case 'reconnecting':
      return {
        kind: 'reconnecting',
        wecomBotId,
        shortId,
        title,
        description: desc,
        status: {
          label: translate('bots.wecom.card.stateReconnecting', 'Reconnecting…'),
          tone: 'neutral'
        },
        live
      }
    case 'disconnected':
      return {
        kind: 'disconnected',
        wecomBotId,
        shortId,
        title,
        description: desc,
        status: {
          label: translate('bots.wecom.card.stateDisconnected', 'Disconnected'),
          tone: 'attention'
        },
        live
      }
    case 'paused':
      return {
        kind: 'paused',
        wecomBotId,
        shortId,
        title,
        description: desc,
        status: {
          label: translate('bots.wecom.card.statePaused', 'Paused'),
          tone: 'warning'
        },
        live
      }
    case 'auth_error':
      return {
        kind: 'auth-error',
        wecomBotId,
        shortId,
        title,
        description: desc,
        status: {
          label: translate('bots.wecom.card.stateAuthError', 'Sign-in failed'),
          tone: 'attention'
        },
        live
      }
  }
}
