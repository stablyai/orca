import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { StructuredAgentSessionMutationCallResult } from './mobile-structured-agent-session-rpc'
import { useMobileStructuredAgentRewind } from './use-mobile-structured-agent-rewind'

type Reply = StructuredAgentSessionMutationCallResult<unknown>
const replies = new Map<string, PromiseWithResolvers<Reply>>()
vi.mock('./mobile-structured-agent-session-rpc', () => ({
  requestStructuredAgentSessionMutation: (args: { sessionId: string }) => {
    const reply = Promise.withResolvers<Reply>()
    replies.set(args.sessionId, reply)
    return reply.promise
  }
}))
vi.mock('../history/mobile-native-chat-rewind-copy', () => ({
  sayMobileNativeChatRewind: (notice: string) => notice
}))

const state = {
  ...EMPTY_STRUCTURED_AGENT_SESSION,
  epoch: 'e1',
  fence: 1,
  status: 'ready' as const,
  items: [
    {
      itemId: 'user-1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: { kind: 'message' as const, role: 'user' as const, blocks: [] }
    }
  ]
}
type Chat = { sourceIdentity: string; sessionId: string }
type Rewind = ReturnType<typeof useMobileStructuredAgentRewind<[]>>
let shown: Rewind | undefined

function PhoneChat(chat: Chat): null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rewind reads only these fields of each.
  const args = {
    ...chat,
    client: {},
    enabled: true,
    connected: true,
    hostSupport: { phoneRewind: true },
    agent: null,
    onSendError: () => {},
    state,
    stateRef: { current: state },
    options: { rewindSupport: { support: { supported: true } }, rewindBlockedReason: undefined },
    turnId: null,
    backgroundTasks: { view: { isMonitoring: false } },
    sendsOut: { sending: () => false },
    commandPendingRef: { current: false },
    queuedMessages: null,
    send: () => Promise.resolve('accepted' as const)
  } as unknown as Parameters<typeof useMobileStructuredAgentRewind<[]>>[0]
  shown = useMobileStructuredAgentRewind(args)
  return null
}

let view: ReactTestRenderer | undefined
async function show(chat: Chat): Promise<Rewind> {
  await act(async () => {
    if (view) {
      view.update(createElement(PhoneChat, chat))
    } else {
      view = create(createElement(PhoneChat, chat))
    }
  })
  return shown!
}
async function rewind(): Promise<void> {
  await act(async () => {
    void shown!.rewind!.request('user-1', () => Promise.resolve(true))
    for (let tick = 0; tick < 5; tick++) {
      await Promise.resolve()
    }
  })
}

afterEach(() => {
  act(() => view?.unmount())
  view = undefined
  replies.clear()
})

it('keeps each chat and host its own rewind hold in one phone view', async () => {
  const hostA = { sourceIdentity: 'host-1', sessionId: 'session-a' }
  const hostB = { sourceIdentity: 'host-1', sessionId: 'session-b' }
  const otherHostA = { sourceIdentity: 'host-2', sessionId: 'session-a' }
  await show(hostA)
  await rewind()
  expect(await shown!.sendWithOutcome()).toBe('rejected')

  expect(await (await show(otherHostA)).sendWithOutcome()).toBe('accepted')
  expect(await (await show(hostB)).sendWithOutcome()).toBe('accepted')
  await rewind()
  expect(await (await show(hostA)).sendWithOutcome()).toBe('rejected')

  await act(async () => {
    replies.get('session-a')!.resolve({ status: 'unknown' })
  })
  expect(await (await show(hostA)).sendWithOutcome()).toBe('accepted')
  expect(await (await show(hostB)).sendWithOutcome()).toBe('rejected')
})
