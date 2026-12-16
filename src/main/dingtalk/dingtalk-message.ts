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
