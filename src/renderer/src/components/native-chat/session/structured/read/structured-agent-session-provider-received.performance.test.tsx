// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionSubscribeEvent } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionProviderReceived } from '../../../../../../../shared/agent-session/view/live-read/agent-session-provider-received'
import { startStructuredAgentSessionLiveRead } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-live-read'
import {
  createStructuredProviderReceipts,
  StructuredProviderReceivedContext,
  useStructuredProviderReceived
} from './structured-agent-session-provider-received'

const cursor = { epoch: 'live', sequence: 12 }
const batch = { cursor, submissions: [], items: [], removedItemIds: [] }
const checkpoint = { type: 'batch' as const, sessionId: 'chat', fence: 1, batch }
afterEach(() => vi.useRealTimers())

it.each([4096, 40960])('wakes only the receipt key among %i other keys', (count) => {
  vi.useFakeTimers()
  let push: (event: AgentSessionSubscribeEvent) => void = () => {}
  const restate = vi.fn()
  const transcript = vi.fn()
  const unrelated = vi.fn()
  const received = createStructuredProviderReceipts((id) => reader.heldTerminal(id), restate)
  const reader = startStructuredAgentSessionLiveRead({
    sessionId: 'chat',
    applyEvent: transcript,
    providerReceived: (event) => received.apply(event.providerReceived),
    applyError: () => {},
    getCursor: () => cursor,
    onContactLost: () => {},
    onHistoryReadInvalidated: () => {},
    subscribeRetryNow: () => () => {},
    readCurrentRequests: vi.fn(),
    subscribe: async (_, onEvent) => {
      push = onEvent
      return { unsubscribe: () => {} }
    }
  })
  const receipt = (providerReceived: AgentSessionProviderReceived) =>
    push({ ...checkpoint, providerReceived })
  push(checkpoint)
  for (let index = 0; index < count; index++) {
    received.subscribe(index + 100, unrelated)
  }
  const label = vi.fn((value: string | undefined) => value)
  const mount = () =>
    renderHook(() => label(useStructuredProviderReceived('orca:send', 11)), {
      wrapper: ({ children }) =>
        createElement(StructuredProviderReceivedContext.Provider, { value: received }, children)
    })
  const botIndex = vi.fn(() => [11])
  receipt(Object.defineProperty({}, 'full', { get: botIndex }))
  expect(botIndex).not.toHaveBeenCalled()
  const detach = received.attach('claude')
  receipt({ full: [11] })
  mount().unmount()
  mount()
  expect(label.mock.calls).toEqual([['Claude'], ['Claude']])
  act(() => detach?.())
  expect(label).toHaveBeenLastCalledWith(undefined)
  received.attach('claude')
  expect(restate).toHaveBeenCalledTimes(2)
  act(() => receipt({ full: [11] }))
  const settled = {
    clientMessageId: 'send',
    fence: 1,
    payloadFingerprint: 'send',
    dispatchState: 'accepted' as const,
    providerItemId: 'claude:session:item',
    reason: null,
    submittedAt: 1,
    resolvedAt: 2
  }
  push({ ...checkpoint, batch: { ...batch, submissions: [settled] } })
  expect(vi.getTimerCount()).toBe(1)
  act(() => receipt({ full: [11, 12] }))
  expect(vi.getTimerCount()).toBe(1)
  expect(received.received(11, 'orca:send')).toBeUndefined()
  expect(transcript).toHaveBeenCalledTimes(1)
  expect(unrelated).not.toHaveBeenCalled()
  reader.dispose()
})
