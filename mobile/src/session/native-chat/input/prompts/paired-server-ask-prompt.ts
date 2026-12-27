import type { PairedServerAskCard } from '../../../../../../src/shared/rpc-contract/paired-server-asks-params'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import {
  pairedServerAskerName,
  type MobilePairedServerDecision
} from './use-mobile-paired-server-asks'

type PairedServerAskPrompt = Pick<MobileChatPermission, 'title' | 'description'> & {
  options: { label: string; send: MobilePairedServerDecision; declines?: true }[]
}

function serverLabel(card: PairedServerAskCard, t: Translate): string {
  // This computer's own name for the server: what it reports about itself could name another.
  return card.serverName || t('chat.pairedServerAsk.thisServer', 'this server')
}

/** The host's one prompt per server, without any of the server's words. Its fallback name has its
 *  own key: "on this server" takes another grammatical case than "Always allow this server". */
export function pairedServerAccessTitle(card: PairedServerAskCard, t: Translate): string {
  return t('chat.pairedServerAsk.serverAccess', 'Let agents on {{server}} message bots here?', {
    server: card.serverName || t('chat.pairedServerAsk.onThisServer', 'this server')
  })
}

/** A Needs you row's lines; a newer host's one prompt per server carries none of the server's words. */
export function pairedServerAskRowText(
  card: PairedServerAskCard,
  from: string,
  botName: string,
  t: Translate
): { title: string; subtitle: string } {
  if (card.kind === 'server_access') {
    return { title: pairedServerAccessTitle(card, t), subtitle: card.serverName || '' }
  }
  return {
    title: t('bots.needs.pairedAsk', '{{from}} wants to message {{name}}', {
      from,
      name: card.botName ?? botName
    }),
    subtitle: [card.serverName, card.subject].filter(Boolean).join(' · ')
  }
}

/** A newer host's one prompt per server answers for the server; an older host's card (no `kind`)
 *  answers one message and shows it, as that host still expects. */
export function pairedServerAskPrompt(
  card: PairedServerAskCard,
  t: Translate
): PairedServerAskPrompt {
  if (card.kind === 'server_access') {
    return {
      title: pairedServerAccessTitle(card, t),
      options: [
        { label: t('chat.pairedServerAsk.once', 'Allow once'), send: 'once' },
        { label: t('chat.pairedServerAsk.alwaysAllow', 'Always allow'), send: 'allow' },
        // A quiet deferral, not a refusal: a neutral button, as on the desktop.
        { label: t('chat.pairedServerAsk.notNow', 'Not now'), send: 'not_now' }
      ]
    }
  }
  // The server's words as plain text: never Markdown, so none reads as this card's own.
  const message = [card.subject, card.body].filter(Boolean).join('\n\n')
  return {
    title: t('chat.pairedServerAsk.title', '{{from}} wants to message {{to}} on this computer', {
      from: pairedServerAskerName(card),
      to: card.botName ?? card.botId
    }),
    ...(message ? { description: message } : {}),
    options: [
      { label: t('chat.pairedServerAsk.once', 'Allow once'), send: 'once' },
      {
        label: t('chat.pairedServerAsk.always', 'Always allow {{server}}', {
          server: serverLabel(card, t)
        }),
        send: 'always'
      },
      { label: t('chat.pairedServerAsk.deny', 'Deny'), send: 'deny', declines: true }
    ]
  }
}
