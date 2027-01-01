import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { registerSavedMobileNativeChatInFlightSends } from './mobile-native-chat-in-flight-sends'
import { UNCONFIRMED_SEND_DEADLINE_MS } from './unconfirmed-send-deadlines'
import { useMobileStructuredSends, type MobileStructuredSends } from './use-mobile-structured-sends'

const saveDraft = vi.hoisted(() => vi.fn())
vi.mock('../drafts/mobile-native-chat-draft-persistence', () => ({
  saveMobileNativeChatDraft: saveDraft
}))
vi.mock('../drafts/mobile-native-chat-draft-store', () => ({
  returnMobileNativeChatInFlightSend: () => {}
}))

type Args = Parameters<typeof useMobileStructuredSends>[0]
let renderer: ReactTestRenderer | undefined
let sends: MobileStructuredSends | undefined

function Sends(args: Args): null {
  sends = useMobileStructuredSends(args)
  return null
}

function show(args: Args): MobileStructuredSends {
  act(() => {
    const element = createElement(Sends, args)
    if (renderer) {
      renderer.update(element)
    } else {
      renderer = create(element)
    }
  })
  return sends!
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
})

const base: Args = {
  sessionKey: 'chat-a',
  sessionId: 'chat-a',
  submissions: [],
  queuedMessages: null,
  onSendError: () => {}
}
// The host holds the send as a queued card: its record has arrived.
const echo = (messageId: string): AgentSessionQueuedMessage[] => [
  {
    messageId,
    position: 0,
    state: 'waiting',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }
  }
]
const send = (clientMessageId: string) => ({
  clientMessageId,
  body: { kind: 'message' as const, role: 'user' as const, blocks: [] },
  queuedAt: 0
})

it('stays unconfirmed from a lost reply until a late echo or the hand-back', () => {
  vi.useFakeTimers()
  const first = show(base)
  expect([first.unconfirmed, first.hasUnconfirmed(base.sessionKey)]).toEqual([false, false])
  let liveBeforeCommit: boolean | undefined
  act(() => {
    sends!.accept(send('lost'))
    sends!.holdUnconfirmed('lost', () => {})
    liveBeforeCommit = first.hasUnconfirmed(base.sessionKey)
  })
  expect([
    liveBeforeCommit,
    first.hasUnconfirmed('chat-b'),
    sends!.unconfirmed,
    sends!.hasUnconfirmed === first.hasUnconfirmed
  ]).toEqual([true, false, true, true])
  // Another chat on the same screen is not held by it.
  expect(show({ ...base, sessionKey: 'chat-b', sessionId: 'chat-b' }).unconfirmed).toBe(false)
  expect(show(base).unconfirmed).toBe(true)
  expect(show({ ...base, queuedMessages: echo('lost') }).unconfirmed).toBe(false)

  const handedBack = vi.fn()
  act(() => {
    sends!.accept(send('dropped'))
    sends!.holdUnconfirmed('dropped', handedBack)
  })
  expect(sends!.unconfirmed).toBe(true)
  act(() => {
    vi.advanceTimersByTime(UNCONFIRMED_SEND_DEADLINE_MS)
  })
  expect(handedBack).toHaveBeenCalledOnce()
  expect(sends!.unconfirmed).toBe(false)
})

it('holds a send saved before the chat reopened until the host records it', () => {
  act(() =>
    registerSavedMobileNativeChatInFlightSends('scope', [
      {
        id: 'saved',
        kind: 'structured',
        text: 'hi',
        skills: [],
        images: [],
        files: [],
        sessionId: 'chat-a',
        clientMessageId: 'reclaimed',
        normalizedText: 'hi',
        baselineTailMessageId: null
      }
    ])
  )
  expect(show(base).unconfirmed).toBe(true)
  expect(show({ ...base, queuedMessages: echo('reclaimed') }).unconfirmed).toBe(false)
})

it('settles a lost reply at once when the host already holds the send', () => {
  const snapshot = { ...base, queuedMessages: echo('early') }
  show(snapshot)
  act(() => {
    sends!.accept(send('early'))
  })
  act(() => {
    sends!.holdUnconfirmed('early', () => {})
  })
  expect(sends!.unconfirmed).toBe(false)
  expect(show(snapshot).unconfirmed).toBe(false)
})

it('keeps a send the host queued for the running turn until the queue that holds it arrives', () => {
  const ids = () => sends!.optimistic.map((entry) => entry.clientMessageId)
  show({ ...base, queuedMessages: [] })
  act(() => {
    sends!.accept(send('steer'))
    sends!.acknowledgeQueued('steer')
  })
  expect(ids()).toEqual(['steer'])
  show({ ...base, queuedMessages: echo('steer') })
  expect(ids()).toEqual([])
  // The queue came first: the later reply brings nothing back.
  act(() => sends!.acknowledgeQueued('steer'))
  expect(ids()).toEqual([])

  // It left the queue again before this phone saw it there.
  show({ ...base, queuedMessages: [] })
  act(() => {
    sends!.accept(send('withdrawn'))
    sends!.acknowledgeQueued('withdrawn')
  })
  show({ ...base, queuedMessages: echo('other') })
  expect(ids()).toEqual([])
})
