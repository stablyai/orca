import type { NativeChatPickerUseTarget } from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-uses'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { isMobileMethodUnavailableError } from '../../../../transport/rpc/mobile-method-unavailable'
import {
  captureRpcOperationSettlement,
  defineRpcOperation
} from '../../../../transport/rpc/rpc-operation'
import type {
  RpcOperationSettlement,
  RpcRequestOutcome
} from '../../../../transport/rpc/rpc-operation-contract'
import {
  readMobileNativeChatMostUsedReply,
  type MobileNativeChatMostUsedReply
} from './mobile-native-chat-most-used-reply'

const readReply = (raw: unknown) => ({
  compatible: true as const,
  variant: 'chat-picker-uses' as const,
  value: readMobileNativeChatMostUsedReply(raw),
  salvage: { droppedPaths: [], droppedCount: 0 }
})
const usesRead = defineRpcOperation({
  name: 'ui.chat-picker-uses-or-skip',
  method: 'ui.getChatPickerUses',
  acceptance: 'success-result-or-skip',
  barrier: 'on-settle',
  read: readReply
})
const useRecord = defineRpcOperation({
  name: 'ui.record-chat-picker-use-or-skip',
  method: 'ui.recordChatPickerUse',
  acceptance: 'success-result-or-skip',
  barrier: 'on-settle',
  read: readReply
})
const LIVE_ONLY = { failWhenDisconnected: true }

type MostUsedState = {
  /** Undefined until the computer answers; null when it shows no Top section. */
  latest: MobileNativeChatMostUsedReply | null | undefined
  lastRequest: number
  lastAccepted: number
  /** Joined only by reads on the same connection: a replaced one drops its calls. */
  reading: { connection: number | undefined; done: Promise<void> } | null
}
const states = new WeakMap<RpcClient, MostUsedState>()

function stateOf(client: RpcClient): MostUsedState {
  let state = states.get(client)
  if (!state) {
    state = { latest: undefined, lastRequest: 0, lastAccepted: 0, reading: null }
    states.set(client, state)
  }
  return state
}

export function latestMobileNativeChatMostUsed(client: RpcClient): MostUsedState['latest'] {
  return stateOf(client).latest
}

export function refreshMobileNativeChatMostUsed(client: RpcClient): Promise<void> {
  const state = stateOf(client)
  const connection = client.getGeneration?.()
  if (state.reading && state.reading.connection === connection) {
    return state.reading.done
  }
  const reading = {
    connection,
    done: settle(state, () =>
      captureRpcOperationSettlement(client, usesRead, undefined, LIVE_ONLY)
    ).finally(() => {
      if (state.reading === reading) {
        state.reading = null
      }
    })
  }
  state.reading = reading
  return reading.done
}

export function recordMobileNativeChatUse(
  client: RpcClient,
  target: NativeChatPickerUseTarget
): Promise<void> {
  return settle(stateOf(client), () =>
    captureRpcOperationSettlement(client, useRecord, target, LIVE_ONLY)
  )
}

async function settle(
  state: MostUsedState,
  request: () => Promise<RpcOperationSettlement<string, MobileNativeChatMostUsedReply | null>>
): Promise<void> {
  const order = ++state.lastRequest
  const settled = await request()
  const latest = settled.status === 'fulfilled' ? answerOf(settled.outcome) : undefined
  // Counting is a convenience: a failed call keeps the last answer.
  if (latest !== undefined && order > state.lastAccepted) {
    state.lastAccepted = order
    state.latest = latest
  }
}

function answerOf(
  outcome: RpcRequestOutcome<string, MobileNativeChatMostUsedReply | null>
): MostUsedState['latest'] {
  if (outcome.kind === 'decoded') {
    return outcome.value
  }
  // An older computer has no such method, so it shows no Top section.
  return outcome.kind === 'outer-refused' &&
    isMobileMethodUnavailableError(outcome.error.code, outcome.error.message)
    ? null
    : undefined
}
