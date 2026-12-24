import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The slice of the app store a bot open and a thread link's navigation watch read. */
type StoreState = {
  activeView: string
  activeWorkspaceKey: string | null
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: string | null
  activePendingCreationId: string | null
  unifiedTabsByWorktree: Record<string, readonly string[]>
  fetchFolderWorkspaces: (args: unknown) => Promise<void>
}
/** Called as zustand calls its listeners, with the state after and before the write. */
type StoreListener = (state: StoreState, previous: StoreState) => void

const mocks = vi.hoisted(() => {
  const listeners = new Set<StoreListener>()
  const state: StoreState = {
    activeView: 'terminal',
    activeWorkspaceKey: 'folder:elsewhere',
    activeWorktreeId: 'folder:elsewhere',
    activeWorkspaceExecutionHostId: null,
    activePendingCreationId: null,
    unifiedTabsByWorktree: {},
    fetchFolderWorkspaces: async () => {}
  }
  const write = (change: () => void): void => {
    const previous = { ...state }
    change()
    listeners.forEach((listener) => listener(state, previous))
  }
  return {
    state,
    listeners,
    fetchFolderWorkspaces: vi.fn(),
    admit: vi.fn(),
    homeOwned: vi.fn(() => true),
    activate: vi.fn(),
    shownChat: vi.fn<() => { entityId: string; id: string } | null>(() => null),
    unavailable: vi.fn(),
    callBotRpc: vi.fn(),
    /** The user shows another workspace, as a workspace switch writes the store. */
    show: (workspace: string): void =>
      write(() => {
        state.activeWorkspaceKey = workspace
        state.activeWorktreeId = workspace
      }),
    /** The pending-creation row's click: setActivePendingWorktreeCreation writes only this field. */
    pickPending: (creationId: string | null): void =>
      write(() => {
        state.activePendingCreationId = creationId
      }),
    /** A server tab frame: tabs change inside a workspace; which workspace is shown does not. */
    tabFrame: (workspace: string, tabs: readonly string[]): void =>
      write(() => {
        state.unifiedTabsByWorktree = { ...state.unifiedTabsByWorktree, [workspace]: tabs }
      }),
    /** A store write that changes no workspace selection, like a catalog read. */
    touch: (): void => write(() => {})
  }
})

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => mocks.state,
    subscribe: (listener: StoreListener) => {
      mocks.listeners.add(listener)
      return () => mocks.listeners.delete(listener)
    }
  }
}))
vi.mock('./items/bot-question-destination', () => ({
  questionHomeOwned: mocks.homeOwned,
  questionOpenedDestination: () => ({
    workspaceId: 'folder:home-1',
    hostId: 'runtime:env-1',
    tabId: 'tab-1'
  })
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspaceWithOutcome: mocks.admit
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: mocks.activate,
  structuredSessionOpenFeedback: {
    unavailable: mocks.unavailable,
    gone: vi.fn(),
    hostCannotOpen: vi.fn()
  }
}))
vi.mock('@/lib/agent-session/open/chat-open-failure-toast', () => ({
  showChatOpenUnavailable: mocks.unavailable
}))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))
vi.mock('@/lib/agent-session/open/bot-link-item-target', () => ({ targetBotChatLatest: vi.fn() }))
vi.mock('@/lib/focused-chat-workers', () => ({ selectFocusedChatTab: mocks.shownChat }))
vi.mock('@/components/native-chat/composer/focus/native-chat-composer-focus-intent', () => ({
  requestNativeChatComposerFocus: vi.fn()
}))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetEnvironmentId: (target: { kind: string; environmentId?: string }) =>
    target.kind === 'environment' ? target.environmentId : null
}))
vi.mock('@/lib/bot-hosts', () => ({
  botTarget: (bot: { hostId: string }) =>
    bot.hostId === 'local'
      ? { kind: 'local' }
      : { kind: 'environment', environmentId: bot.hostId.replace('runtime:', '') },
  callBotRpc: mocks.callBotRpc
}))

import {
  cancelPendingBotThreadOpen,
  runBotThreadOpen
} from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { withBotThreadOpenNavigation } from '@/lib/agent-session/open/bot-thread-open-navigation'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { openBotChatTab, openBotSession, startAndOpenBotChat } from './bot-session-open'
import {
  beginBotItemQuestionOpen,
  isCurrentBotItemQuestionOpen,
  retainQuestionResource,
  cancelBotItemQuestionOpen,
  consumeBotItemQuestionInChat
} from './items/bot-item-question-chat-target'

const opened = { opened: {} }
const missing = { refused: { reason: 'workspace-missing', failureNotified: false } }
const blocked = { refused: { reason: 'path-blocked', failureNotified: true } }
const serverBot = { id: 'bot-1', folderWorkspaceId: 'home-1', hostId: 'runtime:env-1' } as const
const chatOne = { structuredSession: { sessionId: 'chat-1', workspaceId: 'folder:home-1' } }

/** Host calls that would start or reset a chat; recovery must never make them. */
function hostStartsOrResets(): unknown[] {
  return mocks.callBotRpc.mock.calls
    .map(([, method]) => method)
    .filter((method) => method === 'bots.session.start' || method === 'bots.chat.reset')
}

/** A folder-list read that stays pending until `answer` runs, which also lists the Home. */
function heldFolderList(): { answer: () => void } {
  let answer = (): void => {}
  mocks.fetchFolderWorkspaces.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        answer = () => {
          mocks.admit.mockReturnValue(opened)
          resolve()
        }
      })
  )
  return { answer: () => answer() }
}

/** An external thread link still opening; `signal` aborts when a newer navigation takes over. */
function pendingThreadLink(key: string): { signal: AbortSignal } {
  let signal: AbortSignal | undefined
  void runBotThreadOpen(
    key,
    (abort) =>
      new Promise<void>((resolve) => {
        signal = abort
        abort.addEventListener('abort', () => resolve())
      })
  )
  if (!signal) {
    throw new Error('the thread link did not start')
  }
  return { signal }
}

function reset(): void {
  cancelPendingBotThreadOpen()
  vi.clearAllMocks()
  mocks.listeners.clear()
  mocks.state.activeWorkspaceKey = 'folder:elsewhere'
  mocks.state.activeWorktreeId = 'folder:elsewhere'
  mocks.state.activePendingCreationId = null
  mocks.state.unifiedTabsByWorktree = {}
  mocks.state.fetchFolderWorkspaces = mocks.fetchFolderWorkspaces
  mocks.fetchFolderWorkspaces.mockResolvedValue(undefined)
  mocks.homeOwned.mockReturnValue(true)
  mocks.activate.mockResolvedValue(true)
  mocks.shownChat.mockReturnValue(null)
  mocks.callBotRpc.mockResolvedValue(undefined)
}

describe('openBotChatTab', () => {
  beforeEach(reset)

  it('retires an older pending open when the user reopens the visible bot chat', () => {
    mocks.show('folder:home-1')
    mocks.shownChat.mockReturnValue({ entityId: 'chat-1', id: 'tab-1' })
    const older = watchChatOpenIntent('pending-chat')
    try {
      openBotSession(serverBot, 'chat-1')
      expect(older.moved()).toBe(true)
      expect(mocks.listeners.size).toBe(0)
    } finally {
      older.stop()
    }
  })

  it('opens a server bot Home before the chat, on the bot’s host', async () => {
    mocks.admit.mockReturnValue(opened)
    await expect(openBotChatTab(serverBot, 'chat-1')).resolves.toBe(true)
    expect(mocks.admit).toHaveBeenCalledWith('home-1', {
      executionHostId: 'runtime:env-1',
      revealInSidebar: false
    })
    expect(mocks.activate).toHaveBeenCalledWith(
      chatOne,
      expect.objectContaining({ retry: expect.any(Function) }),
      { kind: 'environment', environmentId: 'env-1' }
    )
    expect(mocks.admit.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.activate.mock.invocationCallOrder[0]
    )
    expect(mocks.listeners.size).toBe(0)
  })

  it('offers Retry when the Home list failed, and Retry opens the same chat once it loads', async () => {
    mocks.admit.mockReturnValue(missing)
    mocks.fetchFolderWorkspaces.mockRejectedValueOnce(new Error('list failed'))
    await expect(openBotChatTab(serverBot, 'chat-1')).resolves.toBe(false)
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(mocks.unavailable).toHaveBeenCalledTimes(1)
    const { retry, message, detail } = mocks.unavailable.mock.calls[0][0]
    // One plain body line; there is no raw output, so no details disclosure.
    expect(message).toBe("Bot's Home didn't load.")
    expect(detail).toBeUndefined()

    mocks.fetchFolderWorkspaces.mockImplementationOnce(async () => {
      mocks.admit.mockReturnValue(opened)
    })
    retry()
    await vi.waitFor(() => expect(mocks.activate).toHaveBeenCalledTimes(1))
    expect(mocks.activate.mock.calls[0][0]).toEqual(chatOne)
    expect(hostStartsOrResets()).toEqual([])
  })

  it('retries a failed question after the suspended history deadline', async () => {
    vi.useFakeTimers()
    try {
      const first = {
        requestId: beginBotItemQuestionOpen(),
        hostId: 'runtime:env-1' as const,
        workspaceId: 'folder:home-1',
        sessionId: 'chat-1',
        tabId: 'tab-1',
        itemUid: 'a',
        questionId: 'a'
      }
      const disposed = vi.fn()
      retainQuestionResource(first, disposed, () => true)
      const question = { itemUid: 'b', questionId: 'b', requestId: beginBotItemQuestionOpen() }
      mocks.admit.mockReturnValue(missing)
      mocks.fetchFolderWorkspaces.mockRejectedValueOnce(new Error('offline'))
      await expect(
        openBotChatTab(serverBot, 'chat-1', undefined, undefined, question)
      ).resolves.toBe(false)
      const { retry } = mocks.unavailable.mock.calls[0][0]
      await vi.advanceTimersByTimeAsync(30_001)
      mocks.admit.mockReturnValue(opened)
      retry()
      for (let i = 0; i < 10; i++) {
        await Promise.resolve()
      }
      expect(mocks.activate).toHaveBeenCalledOnce()
      expect(disposed).toHaveBeenCalledOnce()
    } finally {
      cancelBotItemQuestionOpen()
      vi.useRealTimers()
    }
  })

  it('retires the checkpoint for reveal failure and permits a fresh retry', async () => {
    vi.useFakeTimers()
    try {
      const first = {
        requestId: beginBotItemQuestionOpen(),
        hostId: 'runtime:env-1' as const,
        workspaceId: 'folder:home-1',
        sessionId: 'chat-1',
        tabId: 'tab-1',
        itemUid: 'a',
        questionId: 'a'
      }
      const disposed = vi.fn()
      retainQuestionResource(first, disposed, () => true)
      const question = { itemUid: 'b', questionId: 'b', requestId: beginBotItemQuestionOpen() }
      mocks.admit.mockReturnValue(opened)
      mocks.activate.mockImplementationOnce(async (_source, options) => {
        options.feedback.unavailable('', { retry: options.retry })
        return false
      })
      await expect(
        openBotChatTab(serverBot, 'chat-1', undefined, undefined, question)
      ).resolves.toBe(false)
      const { retry } = mocks.unavailable.mock.calls[0][1]
      await vi.advanceTimersByTimeAsync(30_001)
      await retry()
      expect(disposed).toHaveBeenCalledOnce()
      expect(isCurrentBotItemQuestionOpen(question.requestId)).toBe(false)
      expect(mocks.activate).toHaveBeenCalledTimes(2)
    } finally {
      cancelBotItemQuestionOpen()
      vi.useRealTimers()
    }
  })

  it('retries after scoped reader navigation as a new user request', async () => {
    const first = {
      requestId: beginBotItemQuestionOpen(),
      hostId: 'runtime:env-1' as const,
      workspaceId: 'folder:home-1',
      sessionId: 'chat-1',
      tabId: 'tab-1',
      itemUid: 'a',
      questionId: 'a'
    }
    retainQuestionResource(
      first,
      () => {},
      () => true
    )
    const question = { itemUid: 'b', questionId: 'b', requestId: beginBotItemQuestionOpen() }
    mocks.admit.mockReturnValue(missing)
    mocks.fetchFolderWorkspaces.mockRejectedValueOnce(new Error('offline'))
    await expect(openBotChatTab(serverBot, 'chat-1', undefined, undefined, question)).resolves.toBe(
      false
    )
    const { retry } = mocks.unavailable.mock.calls[0][0]
    consumeBotItemQuestionInChat('runtime:env-1', 'folder:home-1', 'chat-1', 'other')
    expect(isCurrentBotItemQuestionOpen(question.requestId)).toBe(true)
    consumeBotItemQuestionInChat('runtime:env-1', 'folder:home-1', 'chat-1', 'tab-1')
    mocks.admit.mockReturnValue(opened)
    retry()
    await vi.waitFor(() => expect(mocks.activate).toHaveBeenCalledOnce())
    expect(isCurrentBotItemQuestionOpen(question.requestId)).toBe(false)
  })

  it.each([
    ['home', 'navigation'],
    ['home', 'question'],
    ['reveal', 'navigation'],
    ['reveal', 'question']
  ])('treats %s failure Retry after %s as a fresh click', async (failure, next) => {
    const first = {
      requestId: beginBotItemQuestionOpen(),
      hostId: 'runtime:env-1' as const,
      workspaceId: 'folder:home-1',
      sessionId: 'chat-1',
      tabId: 'tab-1',
      itemUid: 'a',
      questionId: 'a'
    }
    const disposed = vi.fn()
    retainQuestionResource(first, disposed, () => true)
    const question = { itemUid: 'b', questionId: 'b', requestId: beginBotItemQuestionOpen() }
    if (failure === 'home') {
      mocks.admit.mockReturnValue(missing)
      mocks.fetchFolderWorkspaces.mockRejectedValueOnce(new Error('offline'))
    } else {
      mocks.admit.mockReturnValue(opened)
      mocks.activate.mockImplementationOnce(async (_source, options) => {
        options.feedback.unavailable('', { retry: options.retry })
        return false
      })
    }
    await expect(openBotChatTab(serverBot, 'chat-1', undefined, undefined, question)).resolves.toBe(
      false
    )
    const retry =
      failure === 'home'
        ? mocks.unavailable.mock.calls[0][0].retry
        : mocks.unavailable.mock.calls[0][1].retry
    if (next === 'navigation') {
      consumeBotItemQuestionInChat('runtime:env-1', 'folder:home-1', 'chat-1', 'tab-1')
    } else {
      beginBotItemQuestionOpen()
    }
    mocks.admit.mockReturnValue(opened)
    mocks.activate.mockClear()
    await retry()
    await vi.waitFor(() => expect(mocks.activate).toHaveBeenCalledOnce())
    expect(disposed).toHaveBeenCalledOnce()
    expect(isCurrentBotItemQuestionOpen(question.requestId)).toBe(false)
    cancelBotItemQuestionOpen()
  })

  it('revalidates destination ownership before an explicit retry', async () => {
    const first = {
      requestId: beginBotItemQuestionOpen(),
      hostId: 'runtime:env-1' as const,
      workspaceId: 'folder:home-1',
      sessionId: 'chat-1',
      tabId: 'tab-1',
      itemUid: 'a',
      questionId: 'a'
    }
    retainQuestionResource(
      first,
      () => {},
      () => true
    )
    const question = { itemUid: 'b', questionId: 'b', requestId: beginBotItemQuestionOpen() }
    mocks.admit.mockReturnValue(missing)
    mocks.fetchFolderWorkspaces.mockRejectedValueOnce(new Error('offline'))
    await expect(openBotChatTab(serverBot, 'chat-1', undefined, undefined, question)).resolves.toBe(
      false
    )
    const { retry } = mocks.unavailable.mock.calls[0][0]
    mocks.homeOwned.mockReturnValue(false)
    retry()
    for (let i = 0; i < 10; i++) {
      await Promise.resolve()
    }
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(isCurrentBotItemQuestionOpen(question.requestId)).toBe(false)
    cancelBotItemQuestionOpen()
  })

  it('ignores a late admission after its replacement deadline', async () => {
    vi.useFakeTimers()
    try {
      const first = {
        requestId: beginBotItemQuestionOpen(),
        hostId: 'runtime:env-1' as const,
        workspaceId: 'folder:home-1',
        sessionId: 'chat-1',
        tabId: 'tab-1',
        itemUid: 'a',
        questionId: 'a'
      }
      retainQuestionResource(
        first,
        () => {},
        () => true
      )
      const question = { itemUid: 'b', questionId: 'b', requestId: beginBotItemQuestionOpen() }
      mocks.admit.mockReturnValue(missing)
      const list = heldFolderList()
      const open = openBotChatTab(serverBot, 'chat-1', undefined, undefined, question)
      await vi.advanceTimersByTimeAsync(30_001)
      list.answer()
      await expect(open).resolves.toBe(false)
      expect(mocks.admit).toHaveBeenCalledOnce()
      expect(mocks.activate).not.toHaveBeenCalled()
      expect(mocks.unavailable).not.toHaveBeenCalled()
    } finally {
      cancelBotItemQuestionOpen()
      vi.useRealTimers()
    }
  })

  function suspendedQuestion() {
    const disposed = vi.fn()
    retainQuestionResource(
      {
        requestId: beginBotItemQuestionOpen(),
        hostId: 'runtime:env-1',
        workspaceId: 'folder:home-1',
        sessionId: 'chat-1',
        tabId: 'tab-1',
        itemUid: 'a',
        questionId: 'a'
      },
      disposed,
      () => true
    )
    const question = { itemUid: 'b', questionId: 'b', requestId: beginBotItemQuestionOpen() }
    return { disposed, question }
  }

  it('ignores a late reveal failure and an old retry after a newer question', async () => {
    const { question } = suspendedQuestion()
    mocks.admit.mockReturnValue(opened)
    let fail = (): void => {}
    mocks.activate.mockImplementationOnce(
      (_source, options) =>
        new Promise<boolean>((resolve) => {
          fail = () => {
            options.feedback.unavailable('', { retry: options.retry })
            resolve(false)
          }
        })
    )
    const open = openBotChatTab(serverBot, 'chat-1', undefined, undefined, question)
    await vi.waitFor(() => expect(mocks.activate).toHaveBeenCalledOnce())
    const oldRetry = mocks.activate.mock.calls[0][1].retry
    const newer = beginBotItemQuestionOpen()
    fail()
    await expect(open).resolves.toBe(false)
    await expect(oldRetry()).resolves.toBe(false)
    expect(mocks.unavailable).not.toHaveBeenCalled()
    expect(isCurrentBotItemQuestionOpen(newer)).toBe(true)
    expect(mocks.activate).toHaveBeenCalledOnce()
    cancelBotItemQuestionOpen()
  })

  it.each(['notified', 'stale', 'link', 'unopened', 'rejected'])(
    'retires the suspended history when the open ends as %s',
    async (ending) => {
      const { disposed, question } = suspendedQuestion()
      mocks.admit.mockReturnValue(ending === 'notified' ? blocked : opened)
      if (ending === 'stale' || ending === 'link') {
        mocks.admit.mockReturnValue(missing)
      }
      if (ending === 'unopened') {
        mocks.activate.mockResolvedValueOnce(false)
      } else if (ending === 'rejected') {
        mocks.activate.mockRejectedValueOnce(new Error('offline'))
      }
      const list = ending === 'stale' || ending === 'link' ? heldFolderList() : null
      const open = openBotChatTab(serverBot, 'chat-1', undefined, undefined, question).catch(
        () => false
      )
      if (ending === 'stale') {
        mocks.show('folder:other')
      } else if (ending === 'link') {
        pendingThreadLink('newer-link')
      }
      list?.answer()
      await expect(open).resolves.toBe(false)
      expect(disposed).toHaveBeenCalledOnce()
      cancelBotItemQuestionOpen()
    }
  )

  it.each(['home', 'activation'])(
    'keeps the history a newer question took over when the older %s fails late',
    async (step) => {
      const { disposed, question } = suspendedQuestion()
      let fail = (): void => {}
      if (step === 'home') {
        mocks.admit.mockReturnValue(missing)
        mocks.fetchFolderWorkspaces.mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              fail = () => {
                mocks.admit.mockReturnValue(blocked)
                resolve()
              }
            })
        )
      } else {
        mocks.admit.mockReturnValue(opened)
        mocks.activate.mockImplementationOnce(
          () =>
            new Promise<boolean>((resolve) => {
              fail = () => resolve(false)
            })
        )
      }
      const open = openBotChatTab(serverBot, 'chat-1', undefined, undefined, question)
      const pending = step === 'home' ? mocks.fetchFolderWorkspaces : mocks.activate
      await vi.waitFor(() => expect(pending).toHaveBeenCalledOnce())
      const newer = beginBotItemQuestionOpen()
      fail()
      await expect(open).resolves.toBe(false)
      expect(disposed).not.toHaveBeenCalled()
      expect(isCurrentBotItemQuestionOpen(newer)).toBe(true)
      cancelBotItemQuestionOpen()
    }
  )

  it('lets an ordinary Retry outlive the completed review', async () => {
    const review = new AbortController()
    mocks.admit.mockReturnValue(missing)
    mocks.fetchFolderWorkspaces.mockRejectedValueOnce(new Error('list failed'))
    await expect(openBotChatTab(serverBot, 'chat-1', undefined, review.signal)).resolves.toBe(false)
    const { retry } = mocks.unavailable.mock.calls[0][0]
    review.abort()
    mocks.admit.mockReturnValue(opened)
    retry()
    await vi.waitFor(() => expect(mocks.activate).toHaveBeenCalledTimes(1))
    expect(mocks.activate.mock.calls[0][0]).toEqual(chatOne)
  })

  it('a failed chat open’s Retry repeats the Home step too', async () => {
    mocks.admit.mockReturnValue(opened)
    await openBotChatTab(serverBot, 'chat-1')
    const retry: unknown = mocks.activate.mock.calls[0][1]?.retry
    mocks.admit.mockClear()
    expect(retry).toBeTypeOf('function')
    if (typeof retry === 'function') {
      await retry()
    }
    expect(mocks.admit).toHaveBeenCalledTimes(1)
    expect(mocks.activate).toHaveBeenCalledTimes(2)
    expect(mocks.activate.mock.calls[1][0]).toEqual(chatOne)
  })

  it('a blocked Home path keeps its own notice; the chat row reopens the same chat once the path is back', async () => {
    mocks.admit.mockReturnValue(blocked)
    await expect(openBotChatTab(serverBot, 'chat-1')).resolves.toBe(false)
    expect(mocks.unavailable).not.toHaveBeenCalled()
    expect(mocks.activate).not.toHaveBeenCalled()

    // The folder is back; the user clicks the chat's row in the bot's Chats list.
    mocks.admit.mockReturnValue(opened)
    openBotSession(serverBot, 'chat-1')
    await vi.waitFor(() => expect(mocks.activate).toHaveBeenCalledTimes(1))
    expect(mocks.activate.mock.calls[0][0]).toEqual(chatOne)
    expect(hostStartsOrResets()).toEqual([])
  })

  it('opens a bot on this computer without a Home step', async () => {
    await openBotChatTab({ ...serverBot, hostId: 'local' }, 'chat-1')
    expect(mocks.admit).not.toHaveBeenCalled()
    expect(mocks.activate).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending thread link at the click, before the Home list loads', async () => {
    const older = pendingThreadLink('link-a')
    mocks.admit.mockReturnValue(missing)
    const list = heldFolderList()
    const open = openBotChatTab(serverBot, 'chat-1')
    expect(older.signal.aborted).toBe(true)
    list.answer()
    await expect(open).resolves.toBe(true)
    expect(mocks.activate).toHaveBeenCalledTimes(1)
  })

  it('yields to a thread link opened while the Home list loads, leaving it pending', async () => {
    mocks.admit.mockReturnValue(missing)
    const list = heldFolderList()
    const open = openBotChatTab(serverBot, 'chat-1')
    const newer = pendingThreadLink('link-b')
    list.answer()
    await expect(open).resolves.toBe(false)
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(newer.signal.aborted).toBe(false)
  })

  it('leaves a newer thread link opening when the older chat’s Home list answers', async () => {
    // Admitting the Home selects it, which the link's own navigation watch reads as a newer move.
    mocks.admit.mockImplementation(() => {
      if (mocks.fetchFolderWorkspaces.mock.calls.length === 0) {
        return missing
      }
      mocks.show('folder:home-1')
      return opened
    })
    let answer = (): void => {}
    mocks.fetchFolderWorkspaces.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve
        })
    )
    const open = openBotChatTab(serverBot, 'chat-1')
    await vi.waitFor(() => expect(mocks.fetchFolderWorkspaces).toHaveBeenCalledTimes(1))
    let link: AbortSignal | undefined
    void runBotThreadOpen('link-b', (signal) => {
      link = signal
      return withBotThreadOpenNavigation(
        signal,
        () => new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      )
    })
    answer()
    await expect(open).resolves.toBe(false)
    expect(mocks.admit).toHaveBeenCalledTimes(1)
    expect(mocks.state.activeWorkspaceKey).toBe('folder:elsewhere')
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(link?.aborted).toBe(false)
  })

  it('stays put when the user moves to another workspace while the Home list loads', async () => {
    mocks.admit.mockReturnValue(missing)
    const list = heldFolderList()
    const open = openBotChatTab(serverBot, 'chat-1')
    mocks.show('folder:other')
    list.answer()
    await expect(open).resolves.toBe(false)
    expect(mocks.admit).toHaveBeenCalledTimes(1)
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(mocks.unavailable).not.toHaveBeenCalled()
    expect(mocks.state.activeWorkspaceKey).toBe('folder:other')
  })

  it('stays put when the user goes elsewhere and comes back while the Home list loads', async () => {
    mocks.admit.mockReturnValue(missing)
    const list = heldFolderList()
    const open = openBotChatTab(serverBot, 'chat-1')
    mocks.show('folder:other')
    mocks.show('folder:elsewhere')
    list.answer()
    await expect(open).resolves.toBe(false)
    expect(mocks.admit).toHaveBeenCalledTimes(1)
    expect(mocks.activate).not.toHaveBeenCalled()
  })

  it('stays put when the user picks a workspace still being created while the Home list loads', async () => {
    mocks.admit.mockReturnValue(missing)
    const list = heldFolderList()
    const open = openBotChatTab(serverBot, 'chat-1')
    mocks.pickPending('creation-1')
    list.answer()
    await expect(open).resolves.toBe(false)
    expect(mocks.admit).toHaveBeenCalledTimes(1)
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(mocks.state.activePendingCreationId).toBe('creation-1')
  })

  it('stays put when the user picks a pending workspace and leaves it while the Home list loads', async () => {
    mocks.admit.mockReturnValue(missing)
    const list = heldFolderList()
    const open = openBotChatTab(serverBot, 'chat-1')
    mocks.pickPending('creation-1')
    mocks.pickPending(null)
    list.answer()
    await expect(open).resolves.toBe(false)
    expect(mocks.admit).toHaveBeenCalledTimes(1)
    expect(mocks.activate).not.toHaveBeenCalled()
  })

  it('still opens when a server tab frame lands while the Home list loads', async () => {
    mocks.admit.mockReturnValue(missing)
    const list = heldFolderList()
    const open = openBotChatTab(serverBot, 'chat-1')
    mocks.tabFrame('folder:elsewhere', ['agent-session:chat-2'])
    list.answer()
    await expect(open).resolves.toBe(true)
    expect(mocks.activate).toHaveBeenCalledTimes(1)
  })

  it('still opens when only the catalog changes while the Home list loads', async () => {
    mocks.admit.mockReturnValue(missing)
    const list = heldFolderList()
    const open = openBotChatTab(serverBot, 'chat-1')
    mocks.touch()
    list.answer()
    await expect(open).resolves.toBe(true)
    expect(mocks.admit).toHaveBeenCalledTimes(2)
    expect(mocks.activate).toHaveBeenCalledTimes(1)
  })
})

describe('startAndOpenBotChat', () => {
  beforeEach(() => {
    reset()
    mocks.admit.mockReturnValue(opened)
  })

  it('opens the started chat when the user stayed where they clicked', async () => {
    startAndOpenBotChat(serverBot, async () => 'chat-1', vi.fn())
    await vi.waitFor(() => expect(mocks.activate).toHaveBeenCalledTimes(1))
    expect(mocks.admit).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(mocks.listeners.size).toBe(0))
  })

  it('does not cancel a newer question when an older chat start finishes', async () => {
    let started = (_sessionId: string): void => {}
    startAndOpenBotChat(
      serverBot,
      () =>
        new Promise<string>((resolve) => {
          started = resolve
        }),
      vi.fn()
    )
    mocks.admit.mockReturnValue(missing)
    const held = heldFolderList()
    const requestId = beginBotItemQuestionOpen()
    const question = openBotChatTab(serverBot, 'new-chat', undefined, undefined, {
      requestId,
      itemUid: 'item',
      questionId: 'question'
    })
    await Promise.resolve()
    expect(isCurrentBotItemQuestionOpen(requestId)).toBe(true)
    started('old-chat')
    await Promise.resolve()
    expect(isCurrentBotItemQuestionOpen(requestId)).toBe(true)
    held.answer()
    await question
  })

  it('leaves the window where the user moved while the host started the chat', async () => {
    let started = (_sessionId: string): void => {}
    startAndOpenBotChat(
      serverBot,
      () =>
        new Promise<string>((resolve) => {
          started = resolve
        }),
      vi.fn()
    )
    mocks.show('folder:other')
    started('chat-1')
    await vi.waitFor(() => expect(mocks.listeners.size).toBe(0))
    await Promise.resolve()
    expect(mocks.admit).not.toHaveBeenCalled()
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(mocks.state.activeWorkspaceKey).toBe('folder:other')
  })

  it('leaves a pending workspace the user picked while the host started the chat in front', async () => {
    let started = (_sessionId: string): void => {}
    startAndOpenBotChat(
      serverBot,
      () =>
        new Promise<string>((resolve) => {
          started = resolve
        }),
      vi.fn()
    )
    mocks.pickPending('creation-1')
    started('chat-1')
    await vi.waitFor(() => expect(mocks.listeners.size).toBe(0))
    await Promise.resolve()
    expect(mocks.admit).not.toHaveBeenCalled()
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(mocks.state.activePendingCreationId).toBe('creation-1')
  })

  it('cancels a pending thread link at the click, before the host starts the chat', () => {
    const older = pendingThreadLink('link-a')
    startAndOpenBotChat(serverBot, () => new Promise<string>(() => {}), vi.fn())
    expect(older.signal.aborted).toBe(true)
  })

  it('yields to a thread link opened while the host started the chat', async () => {
    let started = (_sessionId: string): void => {}
    startAndOpenBotChat(
      serverBot,
      () =>
        new Promise<string>((resolve) => {
          started = resolve
        }),
      vi.fn()
    )
    const newer = pendingThreadLink('link-b')
    started('chat-1')
    await vi.waitFor(() => expect(mocks.listeners.size).toBe(0))
    await Promise.resolve()
    expect(mocks.admit).not.toHaveBeenCalled()
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(newer.signal.aborted).toBe(false)
  })

  it('reports a failed start and stops watching', async () => {
    const onError = vi.fn()
    startAndOpenBotChat(serverBot, () => Promise.reject(new Error('no agent')), onError)
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(mocks.listeners.size).toBe(0))
    expect(mocks.activate).not.toHaveBeenCalled()
  })
})
