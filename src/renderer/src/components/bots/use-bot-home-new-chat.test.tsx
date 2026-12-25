// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { queuedMessageEditAcceptsText } from '#shared/native-chat/input/queued-messages/queued-message-edit-command'
import { useNativeChatResumeCommand } from '../native-chat/composer/pickers/use-native-chat-resume-command'
import { useNativeChatComposerEditSession } from '../native-chat/queue/editing/use-native-chat-composer-edit-session'
import { updateNativeChatComposerDraft } from '../native-chat/drafts/native-chat-composer-draft-store'

const mocks = vi.hoisted(() => ({
  bot: null as Bot | null,
  hostBots: [] as Bot[],
  callBotRpc: vi.fn(),
  refreshBotHost: vi.fn(),
  openBotChatTab: vi.fn(),
  openBotHomeTab: vi.fn(),
  sharedBotHostOf: vi.fn((..._args: unknown[]) => null as unknown),
  intentStop: vi.fn(),
  intentMoved: false,
  watchChatOpenIntent: vi.fn(() => ({
    moved: () => mocks.intentMoved,
    linkOpened: () => false,
    navigate: <T,>(fn: () => T) => fn(),
    stop: mocks.intentStop
  }))
}))

vi.mock('./chats/use-bot-chat-identity', () => ({
  useBotChatIdentity: () => mocks.bot
}))
vi.mock('@/lib/bot-hosts', () => ({
  callBotRpc: (...args: unknown[]) => mocks.callBotRpc(...args)
}))
vi.mock('@/lib/bot-catalog', () => ({
  refreshBotHost: (...args: unknown[]) => mocks.refreshBotHost(...args),
  openBotHomeTab: (...args: unknown[]) => mocks.openBotHomeTab(...args)
}))
vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readHostBots: () => mocks.hostBots
}))
vi.mock('./bot-session-open', () => ({
  openBotChatTab: (...args: unknown[]) => mocks.openBotChatTab(...args)
}))
vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({
  sharedBotHostOf: (...args: unknown[]) => mocks.sharedBotHostOf(...args)
}))
vi.mock('@/lib/agent-session/open/chat-open-intent', () => ({
  watchChatOpenIntent: () => mocks.watchChatOpenIntent()
}))

import { useBotHomeNewChat } from './use-bot-home-new-chat'

const HOME_BOT = {
  id: 'bot-1',
  name: 'Helper',
  hostId: 'local',
  folderWorkspaceId: 'folder-1',
  chatSessionId: 'home-session-1',
  agent: 'claude',
  updatedAt: 1
} as unknown as Bot

describe('useBotHomeNewChat', () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    mocks.bot = null
    mocks.hostBots = []
    mocks.intentMoved = false
    mocks.intentStop.mockReset()
    mocks.callBotRpc.mockReset()
    mocks.refreshBotHost.mockReset().mockResolvedValue(undefined)
    mocks.openBotChatTab.mockReset().mockResolvedValue(true)
    mocks.openBotHomeTab.mockReset().mockResolvedValue(true)
    mocks.sharedBotHostOf.mockReset().mockReturnValue(null)
  })

  it('offers /new-chat only in the bot owner or teammate own Home Chat', () => {
    const onError = vi.fn()
    mocks.bot = null
    const nonBot = renderHook(() =>
      useBotHomeNewChat('folder:wt-1', 'session-1', { kind: 'local' }, onError)
    )
    expect(nonBot.result.current).toBeUndefined()

    mocks.bot = HOME_BOT
    const sideChat = renderHook(() =>
      useBotHomeNewChat('folder:folder-1', 'side-session-2', { kind: 'local' }, onError)
    )
    expect(sideChat.result.current).toBeUndefined()

    const homeChat = renderHook(() =>
      useBotHomeNewChat('folder:folder-1', 'home-session-1', { kind: 'local' }, onError)
    )
    expect(homeChat.result.current).toBeDefined()
  })

  it('calls bots.chat.reset, refreshes host, opens the new Home Chat, and guards concurrent runs', async () => {
    const onError = vi.fn()
    const deferred = Promise.withResolvers<{ sessionId: string }>()
    mocks.bot = HOME_BOT
    mocks.callBotRpc.mockReturnValue(deferred.promise)

    const { result } = renderHook(() =>
      useBotHomeNewChat('folder:folder-1', 'home-session-1', { kind: 'local' }, onError)
    )

    let firstNotice: string | null = 'unset'
    let secondNotice: string | null = null
    act(() => {
      firstNotice = result.current!.run()
      secondNotice = result.current!.run()
    })
    expect(firstNotice).toBeNull()
    expect(secondNotice).toContain('Starting')
    expect(mocks.callBotRpc).toHaveBeenCalledTimes(1)
    expect(mocks.callBotRpc).toHaveBeenCalledWith(HOME_BOT, 'bots.chat.reset', { botId: 'bot-1' })

    deferred.resolve({ sessionId: 'home-session-2' })
    await vi.waitFor(() => {
      expect(mocks.openBotChatTab).toHaveBeenCalledWith(
        HOME_BOT,
        'home-session-2',
        expect.anything()
      )
    })
    expect(mocks.refreshBotHost).toHaveBeenCalledWith('local')
    expect(onError).not.toHaveBeenCalled()
  })

  it('reports an error notice when bots.chat.reset fails', async () => {
    const onError = vi.fn()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.bot = HOME_BOT
    mocks.callBotRpc.mockRejectedValue(new Error('host offline'))

    try {
      const { result } = renderHook(() =>
        useBotHomeNewChat('folder:folder-1', 'home-session-1', { kind: 'local' }, onError)
      )
      act(() => {
        expect(result.current!.run()).toBeNull()
      })
      await vi.waitFor(() => {
        expect(onError).toHaveBeenCalledTimes(1)
      })
    } finally {
      consoleError.mockRestore()
    }
  })

  it('reconciles and opens an already-committed replacement Home when bots.chat.reset fails late', async () => {
    const onError = vi.fn()
    mocks.bot = HOME_BOT
    mocks.callBotRpc.mockRejectedValue(new Error('post-commit naming failed'))
    mocks.hostBots = [{ ...HOME_BOT, chatSessionId: 'home-session-2' } as Bot]

    const { result } = renderHook(() =>
      useBotHomeNewChat('folder:folder-1', 'home-session-1', { kind: 'local' }, onError)
    )
    act(() => {
      expect(result.current!.run()).toBeNull()
    })
    await vi.waitFor(() => {
      expect(mocks.openBotChatTab).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'bot-1', chatSessionId: 'home-session-2' }),
        'home-session-2',
        expect.anything()
      )
    })
    expect(onError).not.toHaveBeenCalled()
  })

  it('stops the pre-reset watcher before calling openBotHomeTab on shared hosts', async () => {
    const onError = vi.fn()
    mocks.bot = HOME_BOT
    mocks.sharedBotHostOf.mockReturnValue({ hostId: 'shared-1' })
    mocks.callBotRpc.mockResolvedValue({ sessionId: 'home-session-2' })

    const { result } = renderHook(() =>
      useBotHomeNewChat('folder:folder-1', 'home-session-1', { kind: 'local' }, onError)
    )
    act(() => {
      expect(result.current!.run()).toBeNull()
    })
    await vi.waitFor(() => {
      expect(mocks.openBotHomeTab).toHaveBeenCalledWith(HOME_BOT, expect.any(Object))
    })
    expect(mocks.intentStop).toHaveBeenCalled()
    expect(mocks.openBotChatTab).not.toHaveBeenCalled()
  })

  it('reports an error when opening the replacement Home fails after reset commits', async () => {
    const onError = vi.fn()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.bot = HOME_BOT
    mocks.sharedBotHostOf.mockReturnValue({ hostId: 'shared-1' })
    mocks.hostBots = [{ ...HOME_BOT, chatSessionId: 'home-session-2' } as Bot]
    mocks.callBotRpc.mockResolvedValue({ sessionId: 'home-session-2' })
    mocks.openBotHomeTab.mockRejectedValue(new Error('opener chunk failed'))

    try {
      const { result } = renderHook(() =>
        useBotHomeNewChat('folder:folder-1', 'home-session-1', { kind: 'local' }, onError)
      )
      act(() => {
        expect(result.current!.run()).toBeNull()
      })
      await vi.waitFor(() => {
        expect(onError).toHaveBeenCalledTimes(1)
      })
      expect(mocks.openBotHomeTab).toHaveBeenCalledTimes(1)
    } finally {
      consoleError.mockRestore()
    }
  })

  it('stays quiet when shared-host opening cancels via onQuietStop, but reports silent false', async () => {
    const onError = vi.fn()
    mocks.bot = HOME_BOT
    mocks.sharedBotHostOf.mockReturnValue({ hostId: 'shared-1' })
    mocks.callBotRpc.mockResolvedValue({ sessionId: 'home-session-2' })
    mocks.openBotHomeTab.mockImplementationOnce(
      async (_bot: unknown, opts?: { onQuietStop?: () => void }) => {
        opts?.onQuietStop?.()
        return false
      }
    )

    const { result } = renderHook(() =>
      useBotHomeNewChat('folder:folder-1', 'home-session-1', { kind: 'local' }, onError)
    )
    act(() => {
      expect(result.current!.run()).toBeNull()
    })
    await vi.waitFor(() => {
      expect(mocks.openBotHomeTab).toHaveBeenCalledTimes(1)
    })
    expect(onError).not.toHaveBeenCalled()

    mocks.openBotHomeTab.mockResolvedValueOnce(false)
    act(() => {
      expect(result.current!.run()).toBeNull()
    })
    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledTimes(1)
    })
  })

  it('blocks typed /new-chat at the queued-message Save boundary when active', () => {
    const save = vi.fn()
    const setNotice = vi.fn()
    const draftScopeKey = 'test-edit-new-chat-scope'
    updateNativeChatComposerDraft(draftScopeKey, { text: '/new-chat' }, 'immediate')

    const { result } = renderHook(() => {
      const root = useRef<HTMLDivElement | null>(null)
      const handle = useRef(null)
      return useNativeChatComposerEditSession({
        editSession: {
          canSave: true,
          save,
          cancel: vi.fn()
        },
        root,
        handle,
        ref: null,
        draftScopeKey,
        agent: 'claude',
        structuredTransport: {
          optionSnapshot: [],
          newChat: { run: vi.fn(() => null) }
        } as never,
        sendStructured: vi.fn(),
        ptyCommandRouting: {} as never,
        setNotice,
        disabled: false,
        sendHeld: false,
        submission: { send: vi.fn(), messageDelivery: true },
        peekSendClassification: () => 'chat',
        completeItem: vi.fn()
      })
    })

    act(() => {
      result.current.send()
      result.current.fieldOverrides.editSession?.save()
    })
    expect(save).not.toHaveBeenCalled()
    expect(setNotice).toHaveBeenCalledWith(expect.stringContaining('Commands'))

    // Leading-whitespace /new-chat is also refused at Save.
    setNotice.mockClear()
    updateNativeChatComposerDraft(draftScopeKey, { text: '  /new-chat' }, 'immediate')
    act(() => {
      result.current.fieldOverrides.editSession?.save()
    })
    expect(save).not.toHaveBeenCalled()
    expect(setNotice).toHaveBeenCalledWith(expect.stringContaining('Commands'))

    // A restored queued edit leading with a picked skill named `new-chat` is preserved.
    setNotice.mockClear()
    updateNativeChatComposerDraft(
      draftScopeKey,
      {
        text: '/new-chat keep running',
        document: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'nativeChatSkill',
                  attrs: { token: '/new-chat', path: '/skills/new-chat/SKILL.md' }
                },
                { type: 'text', text: ' keep running' }
              ]
            }
          ]
        }
      },
      'immediate'
    )
    act(() => {
      result.current.fieldOverrides.editSession?.save()
    })
    expect(save).toHaveBeenCalledTimes(1)
    expect(setNotice).not.toHaveBeenCalled()
  })

  it('prevents saving /new-chat into a queued message edit when active', () => {
    expect(
      queuedMessageEditAcceptsText('/new-chat', 'claude', undefined, false, false, false, true)
    ).toBe(false)
    expect(
      queuedMessageEditAcceptsText('  /new-chat', 'claude', undefined, false, false, false, true)
    ).toBe(false)
    expect(
      queuedMessageEditAcceptsText('/new-chat', 'claude', undefined, false, false, false, false)
    ).toBe(true)
  })

  it('routes /new-chat through Orca commands only when enabled, preserves picked skills, and refuses trailing text', () => {
    const runNewChat = vi.fn(() => null)
    const setDraft = vi.fn()
    const setCaret = vi.fn()
    const setActiveSuggestion = vi.fn()
    const setNotice = vi.fn()
    const clearSkillOrigin = vi.fn()
    let pickedSkill = false

    const makeHook = (withNewChat: boolean) =>
      renderHook(() => {
        const textareaRef = useRef(null)
        return useNativeChatResumeCommand({
          structuredTransport: {
            worktreeId: 'folder:folder-1',
            ...(withNewChat ? { newChat: { run: runNewChat } } : {})
          },
          agent: 'claude',
          terminalTabId: 'tab-1',
          picker: {
            autocomplete: {
              mode: 'slash',
              dispatchable: true,
              query: 'new-chat',
              items: [],
              triggerKey: '/:0',
              prefix: '/',
              grouped: false,
              commandsEnabled: true,
              skillsEnabled: true,
              skillStatus: 'ready'
            },
            isPickedSkill: () => pickedSkill,
            clearSkillOrigin
          },
          editor: { textareaRef, setDraft, setCaret, setActiveSuggestion },
          setNotice
        })
      })

    const nonHome = makeHook(false)
    expect(nonHome.result.current.matchesDraft('/new-chat')).toBe(false)
    expect(nonHome.result.current.consume('/new-chat')).toBe(false)
    expect(runNewChat).not.toHaveBeenCalled()

    const home = makeHook(true)
    expect(home.result.current.matchesDraft('/new-chat')).toBe(true)
    // Picked skill with the same name is never hijacked.
    pickedSkill = true
    expect(home.result.current.matchesDraft('/new-chat')).toBe(false)
    pickedSkill = false

    // Trailing text shows a notice instead of dropping the user's message.
    expect(home.result.current.consume('/new-chat hello')).toBe(true)
    expect(runNewChat).not.toHaveBeenCalled()
    expect(setNotice).toHaveBeenCalledWith(expect.stringContaining('/new-chat'))

    // Bare /new-chat runs client-side and clears the draft.
    setNotice.mockClear()
    expect(home.result.current.consume('/new-chat')).toBe(true)
    expect(runNewChat).toHaveBeenCalledTimes(1)
    expect(setDraft).toHaveBeenCalledWith('')
    expect(setNotice).toHaveBeenCalledWith(null)
  })
})
