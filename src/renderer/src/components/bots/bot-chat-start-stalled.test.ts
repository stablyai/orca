// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'

type StoreState = {
  activeView: string
  activeWorkspaceKey: string | null
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: string | null
  activePendingCreationId: string | null
}

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const state: StoreState = {
    activeView: 'terminal',
    activeWorkspaceKey: 'folder:fw-release-helper',
    activeWorktreeId: 'folder:fw-release-helper',
    activeWorkspaceExecutionHostId: null,
    activePendingCreationId: null
  }
  return {
    state,
    listeners,
    /** The transport call the real start path makes; each case decides how it answers. */
    callRuntimeRpc: vi.fn(),
    toastMessage: vi.fn(),
    toastLoading: vi.fn(),
    toastDismiss: vi.fn(),
    show: (workspace: string): void => {
      state.activeWorkspaceKey = workspace
      state.activeWorktreeId = workspace
      listeners.forEach((listener) => listener())
    }
  }
})

// The real start path, from the launch's start call down to the runtime transport, which never
// answers: as a stalled local host, or a paired server that has not answered yet.
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcCall>()),
  callRuntimeRpc: mocks.callRuntimeRpc
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => mocks.state,
    subscribe: (listener: () => void) => {
      mocks.listeners.add(listener)
      return () => mocks.listeners.delete(listener)
    }
  }
}))
vi.mock('sonner', () => ({
  toast: Object.assign(mocks.toastMessage, {
    loading: mocks.toastLoading,
    dismiss: mocks.toastDismiss
  })
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspaceWithOutcome: vi.fn(() => ({ opened: {} })),
  activateAndRevealFolderWorkspace: vi.fn()
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: vi.fn(async () => true)
}))

import { startBotSession } from '@/lib/bot-catalog'
import { startAndOpenBotChat } from './bot-session-open'
import { beginBotChatStart } from './bot-chat-start-generation'

const NOTICE_ID = 'bot-chat-starting'
const STILL_STARTING =
  "Still starting Release helper's chat. You can find it in the bot's chats when the host finishes."
const localBot = {
  id: 'release-helper',
  name: 'Release helper',
  folderWorkspaceId: 'fw-release-helper',
  hostId: 'local'
} as const
const pairedBot = { ...localBot, hostId: 'runtime:env-1' } as const

beforeEach(() => {
  vi.useFakeTimers()
  beginBotChatStart('reset')()
  vi.clearAllMocks()
  mocks.listeners.clear()
  mocks.state.activeWorkspaceKey = 'folder:fw-release-helper'
  mocks.state.activeWorktreeId = 'folder:fw-release-helper'
  mocks.callRuntimeRpc.mockImplementation(() => new Promise(() => {}))
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe.each([
  ['a local host', localBot, 'local'],
  ['a paired server', pairedBot, 'environment']
] as const)('a start %s never answers', (_label, bot, targetKind) => {
  it('asks that host, says the chat is starting, then only that it is still on its way', async () => {
    const onError = vi.fn()
    startAndOpenBotChat(bot, () => startBotSession(bot, { agent: 'codex' }), onError)
    expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(1)
    const [target, method] = mocks.callRuntimeRpc.mock.calls[0] ?? []
    expect(target).toMatchObject({ kind: targetKind })
    expect(method).toBe('bots.session.start')

    await vi.advanceTimersByTimeAsync(500)
    expect(mocks.toastLoading).toHaveBeenCalledWith('Starting chat…', { id: NOTICE_ID })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mocks.toastMessage).toHaveBeenCalledWith(STILL_STARTING, { id: NOTICE_ID })
    expect(onError).not.toHaveBeenCalled()
    expect(mocks.toastDismiss).not.toHaveBeenCalled()
  })

  it('clears the notice when the user moves on, though the host still has not answered', async () => {
    startAndOpenBotChat(bot, () => startBotSession(bot, { agent: 'codex' }), vi.fn())
    await vi.advanceTimersByTimeAsync(500)
    mocks.show('folder:elsewhere')
    expect(mocks.toastDismiss).toHaveBeenCalledWith(NOTICE_ID)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mocks.toastMessage).not.toHaveBeenCalled()
    expect(mocks.listeners.size).toBe(0)
  })

  it('a transport failure goes through the existing error path and clears the notice', async () => {
    const onError = vi.fn()
    const failure = new Error('runtime_unavailable')
    let fail = (_error: Error): void => {}
    mocks.callRuntimeRpc.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject
        })
    )
    startAndOpenBotChat(bot, () => startBotSession(bot, { agent: 'codex' }), onError)
    await vi.advanceTimersByTimeAsync(500)
    fail(failure)
    await vi.advanceTimersByTimeAsync(0)
    expect(onError).toHaveBeenCalledWith(failure)
    expect(mocks.toastDismiss).toHaveBeenCalledWith(NOTICE_ID)
  })
})
