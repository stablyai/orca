// The message a Telegram reply points at, as quoted context for the agent.
import { formatConnectorFileLines } from '../../shared/connectors/connector-file-line'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { displayNameOf, getRealReply } from './telegram-addressing'
import type { TelegramMessage } from './telegram-api-types'
import { listTelegramAttachments } from './telegram-media'
import type { TelegramTrackedThread } from './telegram-state-codec'

export function quotedTelegramContext(
  msg: TelegramMessage,
  ongoing?: Pick<TelegramTrackedThread, 'kind' | 'lastHandledMessageId'> | null
): ConnectorContextItem[] {
  const parent = getRealReply(msg)
  // Every chain follow-up is a reply, so only an older message or a quote says what is meant.
  if (
    ongoing?.kind === 'chain' &&
    !msg.quote &&
    parent &&
    parent.message_id >= (ongoing.lastHandledMessageId ?? 0)
  ) {
    return []
  }
  const files = (parent ? listTelegramAttachments(parent) : []).map(
    ({ kind, name, mimeType: type }) => ({ kind, name, type })
  )
  const text = [
    msg.quote?.text || parent?.text || parent?.caption,
    formatConnectorFileLines(files, null, 'telegram')
  ]
    .filter(Boolean)
    .join('\n\n')
  return text
    ? [{ kind: 'quoted', ...(parent?.from ? { name: displayNameOf(parent.from) } : {}), text }]
    : []
}
