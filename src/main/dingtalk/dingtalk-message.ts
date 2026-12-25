import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ConversationKey } from '../external-conversations/external-conversation-types'

export type DingTalkTarget = { kind: 'dm' | 'group'; id: string }

export type DingTalkAddress = {
  installationId: string
  target: DingTalkTarget
  conversationId: string
}

export function dingTalkKey(address: DingTalkAddress): ConversationKey {
  const { installationId, target, conversationId } = address
  return {
    source: 'dingtalk',
    externalId: JSON.stringify([installationId, target.kind, target.id, conversationId])
  }
}

export function readDingTalkKey(externalId: string): DingTalkAddress | undefined {
  try {
    const parts: unknown = JSON.parse(externalId)
    if (!Array.isArray(parts) || parts.length !== 4) {
      return undefined
    }
    const [installationId, kind, id, conversationId] = parts
    if (
      (kind === 'dm' || kind === 'group') &&
      typeof installationId === 'string' &&
      typeof id === 'string' &&
      typeof conversationId === 'string'
    ) {
      return { installationId, target: { kind, id }, conversationId }
    }
  } catch {
    return undefined
  }
  return undefined
}

/** The assistant's words so far in a session's live turn, for its card preview. */
export function dingTalkPreviewText(sessionId: string): string {
  const live = getStructuredAgentSessionHost()?.reads.liveText(sessionId, {
    appends: true,
    shown: true
  })
  return (live ?? [])
    .flatMap(({ body }) =>
      body.kind === 'message' && body.role === 'assistant'
        ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
        : []
    )
    .join('')
}
