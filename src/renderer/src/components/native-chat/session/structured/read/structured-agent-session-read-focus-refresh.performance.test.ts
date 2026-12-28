// @vitest-environment happy-dom
// Perf contract: returning to a chat refreshes history without redundant listeners or reports (#69397).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionSubscribeEvent } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { AppState } from '@/store/types'
import { documentLiveTextViewer } from '@/runtime/native-chat/session-read/document-viewer-visibility'
import { getStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner'
import { resetStructuredAgentSessionReadOwnersForTests } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'

const mocks = vi.hoisted(() => ({
  call: vi.fn(async (_target: unknown, _method: string, _params?: { shown?: boolean }) => ({
    ok: true
  })),
  subscribe: vi.fn(),
  watchHostContact: vi.fn()
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: mocks.call
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: mocks.subscribe
}))

vi.mock('@/runtime/hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: mocks.watchHostContact
}))

const TARGET = { kind: 'local' } as const

function effects(showsReplyText: boolean) {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport start only reads settings from AppState.
    getState: () => ({ settings: {} }) as AppState,
    subscribeRetryNow: () => () => {},
    showsReplyText
  }
}

function makeSnapshot(
  sessionId: string
): Extract<AgentSessionSubscribeEvent, { type: 'snapshot' }> {
  const cursor = { epoch: 'epoch-1', sequence: 1 }
  return {
    type: 'snapshot',
    sessionId,
    fence: 1,
    page: {
      sessionId,
      epoch: 'epoch-1',
      fence: 1,
      direction: 'tail',
      items: [],
      removedItemIds: [],
      submissions: [],
      window: { oldest: cursor, newest: cursor, nextCursor: cursor },
      liveCursor: cursor,
      hasOlder: false,
      hasNewer: false
    }
  }
}

let visibilityState: DocumentVisibilityState = 'visible'

describe('structured read owner focus and retained-tab refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    visibilityState = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibilityState)
    mocks.call.mockClear()
    mocks.subscribe.mockReset()
    mocks.subscribe.mockImplementation(
      async (_target, params, onEvent: (event: AgentSessionSubscribeEvent) => void) => {
        onEvent(makeSnapshot(params.sessionId))
        return { unsubscribe: vi.fn() }
      }
    )
  })

  afterEach(() => {
    resetStructuredAgentSessionReadOwnersForTests()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('sends one fresh sequenced shown=true on window focus while visible, and zero when hidden or disposed', async () => {
    const owner = getStructuredAgentSessionReadOwner('chat-focus', TARGET)
    const deactivate = owner.activate(effects(true))
    await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(1))
    mocks.call.mockClear()

    // Focus while visibilityState stayed visible sends one fresh shown=true (no false/true flicker, no restart).
    window.dispatchEvent(new Event('focus'))
    expect(mocks.call).toHaveBeenCalledTimes(1)
    expect(mocks.call).toHaveBeenCalledWith(TARGET, 'agentSession.liveTextShown', {
      sessionId: 'chat-focus',
      viewerId: expect.any(String),
      shown: true,
      seq: 2
    })
    expect(mocks.subscribe).toHaveBeenCalledTimes(1)

    // Hidden window focus emits zero refresh signals.
    visibilityState = 'hidden'
    window.dispatchEvent(new Event('focus'))
    expect(mocks.call).toHaveBeenCalledTimes(1)

    // Teardown removes the window focus listener cleanly.
    visibilityState = 'visible'
    deactivate()
    mocks.call.mockClear()
    window.dispatchEvent(new Event('focus'))
    expect(mocks.call).not.toHaveBeenCalled()
  })

  it('sends one fresh shown=true when a retained tab returns sharing a reader without restarting transport', async () => {
    const owner = getStructuredAgentSessionReadOwner('chat-shared', TARGET)
    const deactivateFirst = owner.activate(effects(true))
    await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(1))
    mocks.call.mockClear()

    // Returning a second transcript reader sharing the active owner refreshes without restarting transport.
    const deactivateSecond = owner.activate(effects(true))
    expect(mocks.subscribe).toHaveBeenCalledTimes(1)
    expect(mocks.call).toHaveBeenCalledTimes(1)
    expect(mocks.call).toHaveBeenCalledWith(TARGET, 'agentSession.liveTextShown', {
      sessionId: 'chat-shared',
      viewerId: expect.any(String),
      shown: true,
      seq: 2
    })

    // A non-transcript reader (showsReplyText=false) never triggers a refresh.
    const deactivatePrompt = owner.activate(effects(false))
    expect(mocks.call).toHaveBeenCalledTimes(1)

    // Deactivating both transcript readers leaves only the prompt reader: window focus emits zero refresh signals.
    deactivateSecond()
    deactivateFirst()
    expect(mocks.call).toHaveBeenCalledTimes(2)
    expect(mocks.call).toHaveBeenLastCalledWith(TARGET, 'agentSession.liveTextShown', {
      sessionId: 'chat-shared',
      viewerId: expect.any(String),
      shown: false,
      seq: 3
    })
    window.dispatchEvent(new Event('focus'))
    expect(mocks.call).toHaveBeenCalledTimes(2)

    deactivatePrompt()
  })

  it('registers zero window focus listeners for showsReplyText=false readers and dedupes unhide+focus to one IPC', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const stopHiddenViewer = documentLiveTextViewer(true, async () => ({ ok: true }), {
      shown: () => false,
      subscribe: () => () => {}
    }).subscribeRefresh?.(() => {})
    expect(addSpy.mock.calls.filter(([event]) => event === 'focus')).toHaveLength(0)
    stopHiddenViewer?.()

    // Unhide (visibilitychange hidden->visible) immediately followed by window focus sends 1 shown=true IPC, not 2.
    const chatOwner = getStructuredAgentSessionReadOwner('chat-unhide-focus', TARGET)
    const deactivateChat = chatOwner.activate(effects(true))
    await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(1))
    mocks.call.mockClear()

    visibilityState = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    expect(mocks.call).toHaveBeenCalledTimes(1)
    expect(mocks.call).toHaveBeenLastCalledWith(TARGET, 'agentSession.liveTextShown', {
      sessionId: 'chat-unhide-focus',
      viewerId: expect.any(String),
      shown: false,
      seq: 2
    })

    visibilityState = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
    const shownTrueCalls = mocks.call.mock.calls.filter(
      ([, method, params]) => method === 'agentSession.liveTextShown' && params?.shown === true
    )
    expect(shownTrueCalls).toHaveLength(1)
    deactivateChat()
  })
})
