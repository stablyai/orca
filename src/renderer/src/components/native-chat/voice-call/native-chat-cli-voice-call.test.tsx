// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  hangUpNativeChatCliVoiceCall,
  startNativeChatCliVoiceCall,
  toggleNativeChatCliVoiceCallMute,
  useNativeChatCliVoiceCallMutePending,
  useNativeChatCliVoiceCallMuted,
  useNativeChatCliVoiceCallPhase
} from './native-chat-cli-voice-call'

type StoreState = {
  unifiedTabsByWorktree: Record<string, { id: string }[]>
  ptyIdsByTabId: Record<string, string[]>
  activeTabId: string | null
  activateTab: () => void
  closeTab: () => void
}

const mocks = vi.hoisted(() => {
  const state: StoreState = {
    unifiedTabsByWorktree: {},
    ptyIdsByTabId: {},
    activeTabId: null,
    activateTab: () => {},
    closeTab: () => {}
  }
  return {
    state,
    storeListeners: new Set<() => void>(),
    executionHostScope: 'local',
    issue: vi.fn(),
    end: vi.fn(),
    fork: vi.fn(),
    paste: vi.fn(),
    sendKeys: vi.fn(),
    toastError: vi.fn()
  }
})

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/store/use-app-store-keys', () => ({
  subscribeAppStoreKeys: (_keys: unknown, listener: () => void) => {
    mocks.storeListeners.add(listener)
    return () => mocks.storeListeners.delete(listener)
  }
}))
vi.mock('../../tab-bar/session-actions/tab-session-history-switch', () => ({
  resolveTabSessionHistorySubject: () => ({
    kind: 'chat',
    request: { executionHostScope: mocks.executionHostScope }
  })
}))
vi.mock('../../tab-bar/session-actions/native-chat-cli-fork-run', () => ({
  runNativeChatCliFork: mocks.fork
}))
vi.mock('@/lib/agent-session/launch/prompt/launch-agent-tab-prompt-paste', () => ({
  pasteAgentLaunchPromptOnceReady: mocks.paste
}))
vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-verified-input', () => ({
  sendRuntimePtyInputVerified: mocks.sendKeys
}))
vi.mock('./native-chat-call-identity', () => ({
  issueChatCallIdentity: mocks.issue,
  endChatCallIdentity: mocks.end,
  chatCallIdentityEnv: (token: string) => ({ TOKEN: token })
}))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))

const TARGET = { tabId: 'chat-tab', worktreeId: 'w', sessionId: 'chat' }
type ForkArgs = { onLaunched?: (terminal: { tabId: string; worktreeId: string }) => void }

const storeChanged = () => mocks.storeListeners.forEach((listener) => listener())
const flush = () => act(async () => {})

describe('a Claude chat’s call in a terminal copy', () => {
  beforeEach(() => {
    hangUpNativeChatCliVoiceCall('chat')
    mocks.state.unifiedTabsByWorktree = {}
    mocks.state.ptyIdsByTabId = {}
    mocks.storeListeners.clear()
    mocks.executionHostScope = 'local'
    for (const mock of [mocks.issue, mocks.end, mocks.fork, mocks.paste, mocks.sendKeys]) {
      mock.mockReset()
    }
    mocks.issue.mockResolvedValue('token')
    mocks.paste.mockResolvedValue({ delivered: true })
    mocks.sendKeys.mockResolvedValue(true)
  })

  it('never starts the copy without the chat’s identity', async () => {
    mocks.issue.mockResolvedValue(null)
    const phase = renderHook(() => useNativeChatCliVoiceCallPhase('chat'))
    expect(startNativeChatCliVoiceCall(TARGET)).toBe(true)
    await flush()
    expect(mocks.fork).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalled()
    expect(phase.result.current).toBeNull()
  })

  it('leaves a chat on another computer to the built-in call', () => {
    mocks.executionHostScope = 'runtime:paired'
    expect(startNativeChatCliVoiceCall(TARGET)).toBe(false)
  })

  it('ends when another copy of the chat was already being made', async () => {
    mocks.fork.mockResolvedValue(undefined)
    const phase = renderHook(() => useNativeChatCliVoiceCallPhase('chat'))
    startNativeChatCliVoiceCall(TARGET)
    await flush()
    expect(mocks.fork).toHaveBeenCalledOnce()
    expect(phase.result.current).toBeNull()
    expect(mocks.end).toHaveBeenCalledWith('chat', 'token')
  })

  it('waits for a terminal that shows up after its launch, and ends once it closes', async () => {
    mocks.fork.mockImplementation(async (args: ForkArgs) => {
      args.onLaunched?.({ tabId: 'mirror', worktreeId: 'w' })
    })
    const phase = renderHook(() => useNativeChatCliVoiceCallPhase('chat'))
    startNativeChatCliVoiceCall(TARGET)
    await flush()
    storeChanged()
    expect(phase.result.current).toBe('listening')
    mocks.state.unifiedTabsByWorktree = { w: [{ id: 'mirror' }] }
    storeChanged()
    mocks.state.unifiedTabsByWorktree = { w: [] }
    await act(async () => storeChanged())
    expect(phase.result.current).toBeNull()
  })

  it('says the greeting before the call’s microphone opens', async () => {
    let greeted: () => void = () => {}
    const greeting = vi.fn(() => new Promise<void>((resolve) => (greeted = resolve)))
    mocks.fork.mockImplementation(async (args: ForkArgs) => {
      args.onLaunched?.({ tabId: 'term', worktreeId: 'w' })
    })
    startNativeChatCliVoiceCall(TARGET, greeting)
    await flush()
    expect(greeting).toHaveBeenCalledOnce()
    expect(mocks.paste).not.toHaveBeenCalled()
    greeted()
    await flush()
    expect(mocks.paste).toHaveBeenCalledWith(expect.objectContaining({ content: '/voice call' }))
  })

  it('takes no mute before the call is placed in its terminal', async () => {
    // The terminal is up, but `/voice call` has not reached it yet.
    mocks.paste.mockReturnValue(new Promise(() => {}))
    mocks.fork.mockImplementation(async (args: ForkArgs) => {
      args.onLaunched?.({ tabId: 'term', worktreeId: 'w' })
    })
    mocks.state.ptyIdsByTabId = { term: ['pty'] }
    startNativeChatCliVoiceCall(TARGET)
    await flush()
    const muted = renderHook(() => useNativeChatCliVoiceCallMuted('chat'))
    act(() => {
      expect(toggleNativeChatCliVoiceCallMute('chat')).toBe(true)
    })
    expect(mocks.sendKeys).not.toHaveBeenCalled()
    expect(muted.result.current).toBe(false)
  })

  it('keeps its mute with the call, not with the chat that shows it', async () => {
    mocks.fork.mockImplementation(async (args: ForkArgs) => {
      args.onLaunched?.({ tabId: 'term', worktreeId: 'w' })
    })
    mocks.state.ptyIdsByTabId = { term: ['pty'] }
    startNativeChatCliVoiceCall(TARGET)
    await flush()
    const before = renderHook(() => useNativeChatCliVoiceCallMuted('chat'))
    act(() => {
      expect(toggleNativeChatCliVoiceCallMute('chat')).toBe(true)
    })
    await flush()
    expect(before.result.current).toBe(true)
    // The chat remounts (its terminal was shown): the call is still muted.
    before.unmount()
    expect(renderHook(() => useNativeChatCliVoiceCallMuted('chat')).result.current).toBe(true)
    expect(mocks.sendKeys).toHaveBeenCalledWith('pty', '\x18m', 'driving')
  })

  it('shows muted only once the terminal’s host took the keys, and sends one toggle at a time', async () => {
    mocks.fork.mockImplementation(async (args: ForkArgs) => {
      args.onLaunched?.({ tabId: 'term', worktreeId: 'w' })
    })
    mocks.state.ptyIdsByTabId = { term: ['pty'] }
    let settle: (accepted: boolean) => void = () => {}
    mocks.sendKeys.mockReturnValue(new Promise<boolean>((resolve) => (settle = resolve)))
    startNativeChatCliVoiceCall(TARGET)
    await flush()
    const muted = renderHook(() => useNativeChatCliVoiceCallMuted('chat'))
    const pending = renderHook(() => useNativeChatCliVoiceCallMutePending('chat'))
    act(() => {
      toggleNativeChatCliVoiceCallMute('chat')
    })
    expect(pending.result.current).toBe(true)
    expect(muted.result.current, 'Claude Code still listens until its host takes the keys').toBe(
      false
    )
    // A second press while the first is on its way sends nothing more.
    act(() => {
      toggleNativeChatCliVoiceCallMute('chat')
    })
    expect(mocks.sendKeys).toHaveBeenCalledOnce()
    await act(async () => settle(true))
    expect(pending.result.current).toBe(false)
    expect(muted.result.current).toBe(true)
  })

  it('leaves the shown mute as it was when the host refused the keys', async () => {
    mocks.fork.mockImplementation(async (args: ForkArgs) => {
      args.onLaunched?.({ tabId: 'term', worktreeId: 'w' })
    })
    mocks.state.ptyIdsByTabId = { term: ['pty'] }
    mocks.sendKeys.mockResolvedValue(false)
    startNativeChatCliVoiceCall(TARGET)
    await flush()
    const muted = renderHook(() => useNativeChatCliVoiceCallMuted('chat'))
    act(() => {
      toggleNativeChatCliVoiceCallMute('chat')
    })
    await flush()
    expect(muted.result.current).toBe(false)
  })
})
