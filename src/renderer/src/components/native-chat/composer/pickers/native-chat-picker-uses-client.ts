import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  NativeChatPickerUse,
  NativeChatPickerUseTarget
} from '#shared/native-chat/input/composer/native-chat-picker-uses'

type ChatPickerUsesReply = { limit: number; uses: NativeChatPickerUse[] }

let latest: readonly NativeChatPickerUse[] = []
let lastRequest = 0
let lastAccepted = 0
let reading: Promise<void> | null = null

export function latestNativeChatPickerUses(): {
  uses: readonly NativeChatPickerUse[]
  now: number
} {
  return { uses: latest, now: Date.now() }
}

export function refreshNativeChatPickerUses(): Promise<void> {
  reading ??= request('ui.getChatPickerUses').finally(() => {
    reading = null
  })
  return reading
}

export function recordNativeChatPickerUse(target: NativeChatPickerUseTarget): Promise<void> {
  return request('ui.recordChatPickerUse', target)
}

export async function clearNativeChatPickerUses(): Promise<void> {
  const order = ++lastRequest
  await callRuntimeRpc<{ ok: true }>({ kind: 'local' }, 'ui.clearChatPickerUses')
  accept(order, [])
}

async function request(
  method: 'ui.getChatPickerUses' | 'ui.recordChatPickerUse',
  params?: NativeChatPickerUseTarget
): Promise<void> {
  const order = ++lastRequest
  try {
    const reply = await callRuntimeRpc<ChatPickerUsesReply>({ kind: 'local' }, method, params)
    accept(order, reply.uses)
  } catch {
    // Counting is a convenience: a failed call leaves the menu in its usual order.
  }
}

function accept(order: number, uses: readonly NativeChatPickerUse[]): void {
  if (order > lastAccepted) {
    lastAccepted = order
    latest = uses
  }
}
