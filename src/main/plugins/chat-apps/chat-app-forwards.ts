import type { ConnectorContextItem } from '#shared/connectors/connector-cloud-contract'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { withoutAgentTags } from './chat-app-tags'

/** Of all that one message passes on. */
const MOST_CHARS = 32_000

type Forwarded = Extract<ConnectorContextItem, { kind: 'forwarded' }>
type Message = Pick<ChatIncoming, 'text'> & Partial<Pick<ChatIncoming, 'forwarded'>>

/** What the sender passed on, apart from their own words. */
export function forwardedContext({ forwarded = [] }: Message): Forwarded[] {
  let room = MOST_CHARS
  return forwarded.flatMap(({ sender, text = '' }) => {
    const words = sliceAtCodeUnitLimit(withoutAgentTags(text.trim()), room)
    room -= words.length
    const name = sender?.name
    return words || name
      ? [{ kind: 'forwarded' as const, ...(name ? { name } : {}), text: words }]
      : []
  })
}

/** All words of a message that others only overhear, with what is not of its sender marked. */
export const overheardText = (message: Message): string =>
  [
    withoutAgentTags(message.text.trim()),
    ...forwardedContext(message).map(
      ({ name, text }) => `Forwarded message${name ? ` from ${name}` : ''}:\n${text}`
    )
  ]
    .filter(Boolean)
    .join('\n\n')
