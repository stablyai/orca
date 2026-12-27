import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import type {
  NativeChatPickerUse,
  NativeChatPickerUseTarget
} from '#shared/native-chat/input/composer/native-chat-picker-uses'

type ChatPickerUsesReply = { limit: number; uses: NativeChatPickerUse[] }

type ComputerUses = {
  computer: string | null
  latest: readonly NativeChatPickerUse[]
  lastRequest: number
  lastAccepted: number
  reading: Promise<void> | null
}

let current: ComputerUses | null = null

/** The computer a paired browser is on; null in the app itself. */
export function nativeChatPickerUsesComputer(): string | null {
  return getActiveWebEnvironmentOrNull()?.id ?? null
}

/** A paired browser can move to another computer, whose counts are its own. */
function usesOfComputer(): ComputerUses {
  const computer = nativeChatPickerUsesComputer()
  if (current?.computer !== computer) {
    current = { computer, latest: [], lastRequest: 0, lastAccepted: 0, reading: null }
  }
  return current
}

export function latestNativeChatPickerUses(): {
  uses: readonly NativeChatPickerUse[]
  now: number
} {
  return { uses: usesOfComputer().latest, now: Date.now() }
}

export function refreshNativeChatPickerUses(): Promise<void> {
  const state = usesOfComputer()
  state.reading ??= request('ui.getChatPickerUses').finally(() => {
    state.reading = null
  })
  return state.reading
}

/** Drops a use made on a `computer` the browser has left since. */
export async function recordNativeChatPickerUse(
  target: NativeChatPickerUseTarget,
  computer: string | null
): Promise<void> {
  if (computer === nativeChatPickerUsesComputer()) {
    await request('ui.recordChatPickerUse', target)
  }
}

export async function clearNativeChatPickerUses(): Promise<void> {
  const state = usesOfComputer()
  const order = ++state.lastRequest
  await callRuntimeRpc<{ ok: true }>({ kind: 'local' }, 'ui.clearChatPickerUses')
  accept(state, order, [])
}

async function request(
  method: 'ui.getChatPickerUses' | 'ui.recordChatPickerUse',
  params?: NativeChatPickerUseTarget
): Promise<void> {
  const state = usesOfComputer()
  const order = ++state.lastRequest
  try {
    const reply = await callRuntimeRpc<ChatPickerUsesReply>({ kind: 'local' }, method, params)
    accept(state, order, reply.uses)
  } catch {
    // Counting is a convenience: a failed call leaves the menu in its usual order.
  }
}

function accept(state: ComputerUses, order: number, uses: readonly NativeChatPickerUse[]): void {
  if (order > state.lastAccepted) {
    state.lastAccepted = order
    state.latest = uses
  }
}
