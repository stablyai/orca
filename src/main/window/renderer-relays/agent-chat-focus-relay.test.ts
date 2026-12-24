import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentChatFocusReply,
  AgentChatFocusRequest
} from '../../../shared/agent-conversations/agent-chat-focus-target'

const mocks = vi.hoisted(() => {
  const state: {
    ipcMain: EventEmitter | null
    focusExistingMainWindow: ReturnType<typeof vi.fn>
  } = {
    ipcMain: null,
    focusExistingMainWindow: vi.fn()
  }
  return state
})

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  mocks.ipcMain = new Emitter()
  return { app: {}, ipcMain: mocks.ipcMain }
})

vi.mock('../activation/focus-existing-window', () => ({
  focusExistingMainWindow: mocks.focusExistingMainWindow
}))

import { agentChatFocusWindowNotifier, focusAgentChatInWindow } from './agent-chat-focus-relay'

function createFakeWindow(
  responder: (request: AgentChatFocusRequest) => Omit<AgentChatFocusReply, 'requestId'>,
  delayMs?: number
) {
  const sent: AgentChatFocusRequest[] = []
  const webContents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isLoadingMainFrame: (): boolean => false,
    send: (_channel: string, request: AgentChatFocusRequest) => {
      sent.push(request)
      const sendReply = () => {
        const reply: AgentChatFocusReply = { requestId: request.requestId, ...responder(request) }
        mocks.ipcMain?.emit('ui:agentChatFocusReply', { sender: webContents }, reply)
      }
      if (delayMs !== undefined) {
        setTimeout(sendReply, delayMs)
      } else {
        queueMicrotask(sendReply)
      }
    }
  })
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay uses only isDestroyed, webContents and the closed event.
  return { window: window as unknown as Electron.BrowserWindow, sent }
}

afterEach(() => {
  mocks.focusExistingMainWindow.mockReset()
  vi.useRealTimers()
})

describe('focusAgentChatInWindow', () => {
  it('raises only the confirming window when the initial window delegates to the tab owner', async () => {
    const initial = createFakeWindow(() => ({
      focused: false,
      scrolledToMessage: false,
      delegateToWindowKey: 'tab-win-2',
      delegateTabId: 'agent-chat-tab-v1-abc'
    }))
    const owner = createFakeWindow(() => ({
      focused: true,
      scrolledToMessage: true
    }))
    const notifier = agentChatFocusWindowNotifier({
      resolveWindowForWorktreeTab: () => initial.window,
      resolveLiveWindow: (key) => (key === 'tab-win-2' ? owner.window : null)
    })

    const result = await notifier.focusAgentChat({
      worktreeId: 'wt-1',
      sessionId: 'sess-1',
      tabId: 'agent-session:sess-1',
      messageId: 'msg-42'
    })

    expect(result).toEqual({ focused: true, scrolledToMessage: true })
    expect(owner.sent).toHaveLength(1)
    expect(owner.sent[0]).toMatchObject({
      worktreeId: 'wt-1',
      sessionId: 'sess-1',
      tabId: 'agent-chat-tab-v1-abc',
      messageId: 'msg-42'
    })
    expect(mocks.focusExistingMainWindow).toHaveBeenCalledOnce()
    const revealed = mocks.focusExistingMainWindow.mock.calls[0]?.[0]?.getWindow()
    expect(revealed).toBe(owner.window)
  })

  it('returns focused: false and raises no window when the delegated owner is unavailable', async () => {
    const initial = createFakeWindow(() => ({
      focused: false,
      scrolledToMessage: false,
      delegateToWindowKey: 'missing-window',
      delegateTabId: 'agent-chat-tab-v1-abc'
    }))

    const result = await focusAgentChatInWindow(
      initial.window,
      { worktreeId: 'wt-1', sessionId: 'sess-1', tabId: 'agent-session:sess-1', messageId: 'm1' },
      () => null
    )

    expect(result).toEqual({ focused: false, scrolledToMessage: false })
    expect(mocks.focusExistingMainWindow).not.toHaveBeenCalled()
  })

  it('returns focused: false and raises no window when the delegated owner refuses activation', async () => {
    const initial = createFakeWindow(() => ({
      focused: false,
      scrolledToMessage: false,
      delegateToWindowKey: 'tab-win-2'
    }))
    const owner = createFakeWindow(() => ({
      focused: false,
      scrolledToMessage: false
    }))

    const result = await focusAgentChatInWindow(
      initial.window,
      { worktreeId: 'wt-1', sessionId: 'sess-1', tabId: 'agent-session:sess-1' },
      (key) => (key === 'tab-win-2' ? owner.window : null)
    )

    expect(result).toEqual({ focused: false, scrolledToMessage: false })
    expect(owner.sent).toHaveLength(1)
    expect(mocks.focusExistingMainWindow).not.toHaveBeenCalled()
  })

  it('breaks delegation cycles without raising any window', async () => {
    const winA = createFakeWindow(() => ({
      focused: false,
      scrolledToMessage: false,
      delegateToWindowKey: 'win-b'
    }))
    const winB = createFakeWindow(() => ({
      focused: false,
      scrolledToMessage: false,
      delegateToWindowKey: 'win-a'
    }))

    const result = await focusAgentChatInWindow(
      winA.window,
      { worktreeId: 'wt-1', sessionId: 'sess-1', tabId: 'agent-session:sess-1' },
      (key) => (key === 'win-b' ? winB.window : winA.window)
    )

    expect(result).toEqual({ focused: false, scrolledToMessage: false })
    expect(winA.sent).toHaveLength(1)
    expect(winB.sent).toHaveLength(1)
    expect(mocks.focusExistingMainWindow).not.toHaveBeenCalled()
  })

  it('propagates the reduced remaining budget with reply reserve across delegated hops', async () => {
    vi.useFakeTimers()
    const initial = createFakeWindow(
      () => ({
        focused: false,
        scrolledToMessage: false,
        delegateToWindowKey: 'tab-win-2',
        delegateTabId: 'agent-chat-tab-v1-abc'
      }),
      3_500
    )
    const owner = createFakeWindow(() => ({
      focused: true,
      scrolledToMessage: true
    }))

    const pending = focusAgentChatInWindow(
      initial.window,
      { worktreeId: 'wt-1', sessionId: 'sess-1', tabId: 'agent-session:sess-1', messageId: 'm1' },
      (key) => (key === 'tab-win-2' ? owner.window : null)
    )
    await vi.advanceTimersByTimeAsync(3_500)
    const result = await pending

    expect(result).toEqual({ focused: true, scrolledToMessage: true })
    expect(initial.sent[0]?.timeoutMs).toBe(9_500)
    expect(owner.sent[0]?.timeoutMs).toBe(6_000)

    const slowInitial = createFakeWindow(
      () => ({
        focused: false,
        scrolledToMessage: false,
        delegateToWindowKey: 'tab-win-3'
      }),
      9_700
    )
    const lateOwner = createFakeWindow(() => ({ focused: true, scrolledToMessage: false }))
    const latePending = focusAgentChatInWindow(
      slowInitial.window,
      { worktreeId: 'wt-1', sessionId: 'sess-1', tabId: 'agent-session:sess-1', messageId: 'm1' },
      (key) => (key === 'tab-win-3' ? lateOwner.window : null)
    )
    await vi.advanceTimersByTimeAsync(9_700)
    await expect(latePending).resolves.toEqual({ focused: true, scrolledToMessage: false })
    expect(lateOwner.sent[0]?.timeoutMs).toBe(0)
  })

  it('skips delegated hops and window raise when isStillAllowed turns false mid-flight', async () => {
    let allowed = true
    const initial = createFakeWindow(() => {
      allowed = false
      return {
        focused: false,
        scrolledToMessage: false,
        delegateToWindowKey: 'tab-win-2'
      }
    })
    const delegatedOwner = createFakeWindow(() => ({ focused: true, scrolledToMessage: true }))

    const cancelledBeforeDelegation = await focusAgentChatInWindow(
      initial.window,
      { worktreeId: 'wt-1', sessionId: 'sess-1', tabId: 'agent-session:sess-1' },
      (key) => (key === 'tab-win-2' ? delegatedOwner.window : null),
      { isStillAllowed: () => allowed }
    )
    expect(cancelledBeforeDelegation).toEqual({ focused: false, scrolledToMessage: false })
    expect(delegatedOwner.sent).toHaveLength(0)
    expect(mocks.focusExistingMainWindow).not.toHaveBeenCalled()

    allowed = true
    const confirming = createFakeWindow(() => {
      allowed = false
      return { focused: true, scrolledToMessage: true }
    })
    const cancelledBeforeRaise = await focusAgentChatInWindow(
      confirming.window,
      { worktreeId: 'wt-1', sessionId: 'sess-1', tabId: 'agent-session:sess-1' },
      undefined,
      { isStillAllowed: () => allowed }
    )
    expect(cancelledBeforeRaise).toEqual({ focused: false, scrolledToMessage: false })
    expect(mocks.focusExistingMainWindow).not.toHaveBeenCalled()
  })
})
