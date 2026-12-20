import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalSubmission } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import {
  registerSavedMobileNativeChatInFlightSends,
  readMobileNativeChatInFlightSendsByScope
} from './mobile-native-chat-in-flight-sends'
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
  draftKey: 'scope',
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

it('does not let an echo in another workspace retire a matching session and client id', () => {
  vi.useFakeTimers()
  const scope = 'host\0a\0tab'
  const other = 'host\0b\0tab'
  for (const key of [scope, other]) {
    registerSavedMobileNativeChatInFlightSends(key, [
      {
        id: 'duplicate',
        kind: 'structured',
        text: key,
        skills: [],
        files: [],
        images: [],
        sessionId: 'shared',
        clientMessageId: 'journal',
        normalizedText: key,
        baselineTailMessageId: null
      }
    ])
  }
  const here = { ...base, sessionId: 'shared', sessionKey: 'ws-a', draftKey: scope }
  const there = { ...here, sessionKey: 'ws-b', draftKey: other, queuedMessages: echo('journal') }
  expect(show(here).unconfirmed).toBe(true)
  expect(show(there).unconfirmed).toBe(false)
  const remaining = readMobileNativeChatInFlightSendsByScope()
  expect(remaining.has(other)).toBe(false)
  expect(remaining.get(scope)).toMatchObject([{ id: 'duplicate', text: scope }])
  expect(show({ ...here, queuedMessages: echo('journal') }).unconfirmed).toBe(false)
  expect(readMobileNativeChatInFlightSendsByScope().has(scope)).toBe(false)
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

it.each([51, 510])('answers for its chat without visiting %i unresolved sends', (count) => {
  vi.useFakeTimers()
  show(base)
  act(() => {
    for (let index = 0; index < count; index += 1) {
      sends!.holdUnconfirmed(`lost-${index}`, () => {})
    }
  })
  // Every Map iteration, by the map it walked.
  const spies = [
    vi.spyOn(Map.prototype, 'keys'),
    vi.spyOn(Map.prototype, 'values'),
    vi.spyOn(Map.prototype, 'entries'),
    vi.spyOn(Map.prototype, 'forEach'),
    vi.spyOn(Map.prototype, Symbol.iterator)
  ]
  for (let render = 0; render < 100; render += 1) {
    const shown = show(base)
    expect([shown.unconfirmed, shown.hasUnconfirmed(base.sessionKey)]).toEqual([true, true])
  }
  // Only maps holding the unresolved sends count: React's own bookkeeping maps are tiny.
  const visits = spies
    .flatMap((spy) => spy.mock.contexts)
    .reduce<number>(
      (total, map) => total + (map instanceof Map && map.size >= count ? map.size : 0),
      0
    )
  for (const spy of spies) {
    spy.mockRestore()
  }
  expect(visits).toBe(0)
  // Another chat has none; a late echo for one send leaves the rest; the hand-back ends them all.
  expect(show({ ...base, sessionKey: 'chat-b', sessionId: 'chat-b' }).unconfirmed).toBe(false)
  expect(show({ ...base, queuedMessages: echo('lost-0') }).unconfirmed).toBe(true)
  act(() => {
    vi.advanceTimersByTime(UNCONFIRMED_SEND_DEADLINE_MS)
  })
  expect(show(base).unconfirmed).toBe(false)
})

it.each([51, 510])(
  'changes held sends without rescanning %i unchanged queued rows and submissions',
  (count) => {
    let reads = 0
    const counted = <T extends object>(rows: T[]): T[] =>
      new Proxy(rows, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) {
            reads += 1
          }
          return Reflect.get(target, key, receiver)
        }
      })
    const snapshot: Args = {
      ...base,
      queuedMessages: counted(Array.from({ length: count }, (_, index) => echo(`q${index}`)[0]!)),
      submissions: counted(
        Array.from({ length: count }, (_, index): AgentJournalSubmission => ({
          clientMessageId: `s${index}`,
          fence: 1,
          payloadFingerprint: '',
          dispatchState: 'accepted',
          providerItemId: null,
          reason: null,
          submittedAt: 0,
          resolvedAt: 0
        }))
      )
    }
    show(snapshot)
    // An optimistic send the host already holds is matched once, when it is accepted.
    act(() => sends!.accept(send('q0')))
    expect(reads).toBeGreaterThan(0)
    reads = 0
    saveDraft.mockClear()
    act(() => sends!.holdUnconfirmed('unmatched', () => {}))
    expect(sends!.unconfirmed).toBe(true)
    // Its lost reply holds nothing and wakes no second pass over the host rows.
    act(() => sends!.holdUnconfirmed('q0', () => {}))
    expect(show(snapshot).unconfirmed).toBe(true)
    expect([reads, saveDraft.mock.calls.length]).toEqual([0, 0])
  }
)

it('keeps an already recorded send unheld when both lost-reply handlers ask', () => {
  vi.useFakeTimers()
  const confirmRecorded = vi.fn(() => null)
  const snapshot = { ...base, confirmRecorded, queuedMessages: echo('early') }
  show(snapshot)
  act(() => sends!.accept(send('early')))
  // The send hook and the chat's send bridge each handle the same unknown reply.
  act(() => {
    sends!.holdUnconfirmed('early', () => {})
    sends!.holdUnconfirmed('early', () => {})
  })
  expect([show(snapshot).unconfirmed, vi.getTimerCount()]).toEqual([false, 0])
  act(() => {
    vi.advanceTimersByTime(UNCONFIRMED_SEND_DEADLINE_MS)
  })
  expect(confirmRecorded).not.toHaveBeenCalled()
})

it.each([51, 510])('retains nothing after %i late echoes of held sends', (cycles) => {
  vi.useFakeTimers()
  show(base)
  const ids = Array.from({ length: cycles }, (_, cycle) => `late-${cycle}`)
  for (const id of ids) {
    act(() => sends!.accept(send(id)))
    act(() => sends!.holdUnconfirmed(id, () => {}))
    expect(show({ ...base, queuedMessages: echo(id) }).unconfirmed).toBe(false)
  }
  expect(vi.getTimerCount()).toBe(0)
  // A remembered id would skip its hold: every one still takes a real deadline.
  act(() => {
    for (const id of ids) {
      sends!.holdUnconfirmed(id, () => {})
    }
  })
  expect(vi.getTimerCount()).toBe(cycles)
})
