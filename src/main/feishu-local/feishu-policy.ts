import { z } from 'zod'
import {
  FeishuChatId,
  FeishuDmAllowlist,
  FeishuGroupPolicy,
  FeishuOpenId,
  type FeishuRefusal
} from '../../shared/bots/feishu-local'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { Binding } from './feishu-binding'
import type { FeishuMessage } from './feishu-message'

const legacyGroupPolicy = lazyZodSchema(() =>
  z.strictObject({
    chatId: FeishuChatId,
    members: z.array(FeishuOpenId).min(1).max(50)
  })
)

export function readFeishuGroupPolicy(value: unknown): FeishuGroupPolicy | undefined {
  const parsed = parseJson(value)
  const current = FeishuGroupPolicy.safeParse(parsed)
  if (current.success) {
    return current.data
  }
  const legacy = legacyGroupPolicy.safeParse(parsed)
  return legacy.success
    ? { chatIds: [legacy.data.chatId], senders: legacy.data.members }
    : undefined
}

export function readFeishuDmAllowlist(value: unknown): FeishuDmAllowlist {
  return FeishuDmAllowlist.safeParse(parseJson(value)).data ?? []
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value
  }
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

export function feishuDmAllowed(binding: Binding, message: FeishuMessage): boolean {
  if (message.sender_id === binding.owner) {
    return message.chat_id === binding.chat
  }
  return binding.dmAllowlist.includes(message.sender_id)
}

export function feishuDmRefusal(
  binding: Binding,
  message: FeishuMessage
): FeishuRefusal | undefined {
  return binding.owner && !feishuDmAllowed(binding, message)
    ? { kind: 'dm', id: message.sender_id, at: Date.now() }
    : undefined
}
