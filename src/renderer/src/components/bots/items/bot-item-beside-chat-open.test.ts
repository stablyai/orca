// @vitest-environment happy-dom
import { useRef } from 'react'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type * as BotSessionOpenModule from '../bot-session-open'
import type * as BotChatTreeModule from '../chat-tree/use-bot-chat-tree'
import type { NativeChatComposerHandle } from '@/components/native-chat/composer/native-chat-composer-types'
import { toast } from 'sonner'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { endSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'

type Mocks = {
  rpc: (host: unknown, method: string, params?: unknown) => Promise<unknown>
  /** Replaces the chat open for a test that scripts what the open does; null runs the real one. */
  openChat:
    | null
    | ((
        bot: unknown,
        sessionId: string,
        intent: unknown,
        signal: unknown,
        options?: { onSuperseded?: () => void }
      ) => Promise<boolean>)
  /** The bot's kept chat tree. */
  chats: { chatId: string; liveSessionId?: string }[]
}

const mocks = vi.hoisted(() => {
  const hoisted: Mocks & { rpc: ReturnType<typeof vi.fn<Mocks['rpc']>> } = {
    rpc: vi.fn<Mocks['rpc']>(),
    openChat: null,
    chats: []
  }
  return hoisted
})

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (host: unknown, method: string, params?: unknown) =>
    mocks.rpc(host, method, params),
  callRuntimeRpcResponse: async (host: unknown, method: string, params?: unknown) => ({
    id: 'rpc-1',
    ok: true as const,
    result: await mocks.rpc(host, method, params)
  })
}))
vi.mock('../bot-session-open', async (importOriginal) => {
  const actual = await importOriginal<typeof BotSessionOpenModule>()
  return {
    ...actual,
    openBotChatTab: (...args: Parameters<typeof actual.openBotChatTab>) =>
      mocks.openChat ? mocks.openChat(...args) : actual.openBotChatTab(...args)
  }
})
vi.mock('../chat-tree/use-bot-chat-tree', async (importOriginal) => ({
  ...(await importOriginal<typeof BotChatTreeModule>()),
  readBotChats: () => mocks.chats
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), custom: vi.fn() } }))
vi.mock('../needs-you/BotHoverNeedsYou', () => ({ revealBotHome: vi.fn() }))

import {
  openNeedsYouItem,
  answeredChatSessions,
  openBotItemInItsChat
} from './bot-item-beside-chat-open'
import {
  openBotItem,
  declineBotItemOpenRequest,
  usePendingBotItemOpenRequest
} from './bot-item-open'
import { supersedeItemOpen } from './newest-item-open'
import { useNativeChatComposerRevealFocus } from '@/components/native-chat/composer/focus/use-native-chat-composer-reveal-focus'
import { activateCyclableTab } from '@/lib/workspace/tabs/ipc-tab-switch'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import {
  cancelPendingChatOpen,
  type ChatOpenIntent,
  watchChatOpenIntent
} from '@/lib/agent-session/open/chat-open-intent'
import {
  registerNativeChatComposerReclaim,
  requestNativeChatComposerFocus,
  suppressComposerFocusForItemOpen
} from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'

const HOME_ID = 'bot-home-1'
const HOME = `folder:${HOME_ID}`
const ELSEWHERE_ID = 'project-x'
const ELSEWHERE = `folder:${ELSEWHERE_ID}`

const BOT: Bot = {
  id: 'bot-1',
  name: 'Example Bot',
  hostId: 'local',
  folder: 'example',
  folderWorkspaceId: HOME_ID,
  agent: 'claude',
  avatar: null,
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home-chat'
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog stamps a paired server's id on its bots.
const PAIRED_BOT = { ...BOT, hostId: 'runtime:env-1' } as unknown as Bot

function item(chat: Partial<BotItem['chat']> = {}, owner = BOT.id): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the open reads only these fields.
  return {
    uid: 'item-12',
    status: 'needs_you',
    owner: { botId: owner, name: null },
    chat: { id: 'chat-a', kind: 'chat', title: 'Draft release notes', ...chat }
  } as unknown as BotItem
}

type Tabs = { a: string; b: string; file: string }

/** Home with chats A and B open, B in front; `shown` is the workspace on screen. */
function seed(shown: string): Tabs {
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({ id: HOME_ID, name: 'Example Bot', folderPath: '/tmp/example' }),
      makeFolderWorkspace({ id: ELSEWHERE_ID, name: 'Project X', folderPath: '/tmp/x' })
    ],
    fetchFolderWorkspaces: async () => {},
    activeWorktreeId: shown,
    activeView: 'terminal'
  })
  const store = useAppStore.getState()
  const chat = (entityId: string, label: string): string =>
    store.createUnifiedTab(HOME, 'agent-session', {
      id: structuredAgentSessionTabId(entityId),
      entityId,
      agentSessionAgent: 'claude',
      label
    }).id
  const a = chat('chat-a', 'Draft release notes')
  const file = store.createUnifiedTab(HOME, 'editor', { entityId: '/tmp/example/notes.md' }).id
  const b = chat('chat-b', 'Fix login test')
  return { a, b, file }
}

function focusedChat(): string | null {
  const state = useAppStore.getState()
  return state.activeWorktreeId === HOME
    ? (selectFocusedChatTab(state, HOME)?.entityId ?? null)
    : null
}

function requestedItem(bot: Bot = BOT): string | null {
  return renderHook(() => usePendingBotItemOpenRequest(bot)).result.current?.uid ?? null
}

function requestedTrigger(): Element | null | undefined {
  return renderHook(() => usePendingBotItemOpenRequest(BOT)).result.current?.trigger
}

/** The Activity row a Cmd/Ctrl-click opened the item from. */
function activityRow(): HTMLElement {
  const row = document.createElement('button')
  document.body.append(row)
  return row
}

/** The bot's host: `live` is the session an item's answer goes to, absent on an older host. */
function hostAnswering(live?: string, reveal: 'opens' | 'refused' | 'unreachable' = 'opens'): void {
  mocks.rpc.mockImplementation(async (_host, method) => {
    if (method === 'bots.items.chatOpenTarget') {
      return { sessionId: 'saved-chat', ...(live ? { answerSessionId: live } : {}) }
    }
    if (method === 'orchestration.partyLocation' && live) {
      return { location: { kind: 'chat', sessionId: live, worktreeId: HOME } }
    }
    if (method !== 'agentSession.reveal' || !live) {
      return {}
    }
    if (reveal === 'refused') {
      return { ok: false, refusal: { code: 'agent_session_unsupported' } }
    }
    if (reveal === 'unreachable') {
      throw new Error('host unreachable')
    }
    // As the host's own publication draws it: listed, never brought to the front.
    useAppStore.getState().createUnifiedTab(HOME, 'agent-session', {
      id: structuredAgentSessionTabId(live),
      entityId: live,
      agentSessionAgent: 'claude',
      label: 'Chat',
      activate: false
    })
    return { ok: true, sessionId: live, workspaceId: HOME, agent: 'claude' }
  })
}

/** Holds the host's answer to `held` until the returned function runs. */
function holdHost(held: string): () => void {
  const answer = mocks.rpc.getMockImplementation()!
  const { promise, resolve } = Promise.withResolvers<void>()
  mocks.rpc.mockImplementation(async (host, method, params) => {
    if (method === held) {
      await promise
    }
    return answer(host, method, params)
  })
  return resolve
}

function calls(method: string): unknown[] {
  return mocks.rpc.mock.calls.flatMap((call) => (call[1] === method ? [call[2]] : []))
}

async function settle(): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    await Promise.resolve()
  }
}

/** A chat open the test resolves: `place` puts A in front as activation does, outside any navigate. */
function heldOpen(): {
  intent: () => ChatOpenIntent
  place: (tabId: string) => void
  resolve: (opened: boolean) => void
} {
  let intent: ChatOpenIntent | null = null
  let resolve: (opened: boolean) => void = () => {}
  mocks.openChat = (_bot, _session, passed) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: openBotChatTab's third argument.
    intent = passed as ChatOpenIntent
    return new Promise<boolean>((done) => {
      resolve = done
    })
  }
  return {
    intent: () => intent!,
    place: (tabId) => {
      useAppStore.getState().setActiveWorktree(HOME)
      useAppStore.getState().activateTab(tabId, { worktreeId: HOME })
    },
    resolve: (opened) => resolve(opened)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.rpc.mockReset()
  mocks.rpc.mockImplementation(async () => ({}))
  mocks.openChat = null
  mocks.chats = []
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  clearRuntimeCompatibilityCache()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  const pending = renderHook(() => usePendingBotItemOpenRequest(BOT)).result.current
  if (pending) {
    declineBotItemOpenRequest(pending)
  }
  endSharedBotPendingOpen()
})

describe('answeredChatSessions', () => {
  it('names the chat that asked by its root and its /clear successor, a deleted chat as Home', () => {
    mocks.chats = [{ chatId: 'chat-a', liveSessionId: 'chat-a-cleared' }]
    expect(answeredChatSessions(BOT, item())).toEqual(['chat-a-cleared', 'chat-a'])
    expect(answeredChatSessions(BOT, item({ kind: 'home', id: 'home-root' }))).toEqual([
      'home-root',
      'home-chat'
    ])
    expect(answeredChatSessions(BOT, item({ gone: true }))).toEqual(['home-chat'])
    const askedIn = { id: 'chat-b', kind: 'chat' as const }
    const asked = { ...item(), question: { eventId: 'e9', text: 'Ship it?', askedIn } }
    expect(answeredChatSessions(BOT, asked)).toEqual(['chat-b'])
  })

  it('keeps the open as it was for a group room, an automation run, another bot, or a teammate', () => {
    expect(answeredChatSessions(BOT, item({ kind: 'automation', id: 'run-1' }))).toBeNull()
    expect(answeredChatSessions(BOT, item({}, 'bot-2'))).toBeNull()
    expect(answeredChatSessions(BOT, item({ id: 'bot-group-member-1' }))).toBeNull()
    const viewer = { ...BOT, shareViewer: { accountId: 'acct-2', ownerName: 'Sam', people: [] } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only shareViewer's presence is read.
    expect(answeredChatSessions(viewer as unknown as Bot, item())).toBeNull()
    const placeholder = { ...BOT, folderWorkspaceId: 'accepted-share-bot-1' }
    expect(answeredChatSessions(placeholder, item())).toBeNull()
  })
})

describe('a chat with no open tab, whose bot chats are unread', () => {
  const CLEARED: [string, Partial<BotItem['chat']>, string][] = [
    ['side chat', { id: 'chat-q' }, 'chat-q-cleared'],
    ['Home Chat', { id: 'home-chat', kind: 'home' }, 'home-chat-cleared']
  ]

  it.each(CLEARED)('Activity reaches the item beside a cleared %s', async (_name, chat, live) => {
    for (const shown of [ELSEWHERE, HOME]) {
      useAppStore.setState(useAppStore.getInitialState(), true)
      seed(shown)
      mocks.rpc.mockClear()
      hostAnswering(live)
      openBotItemInItsChat(BOT, item(chat), null, true)
      await vi.waitFor(() => expect(focusedChat()).toBe(live))
      expect(requestedItem()).toBe('item-12')
      expect(calls('bots.items.chatOpenTarget')).toEqual([{ item: 'item-12' }])
      declineBotItemOpenRequest(renderHook(() => usePendingBotItemOpenRequest(BOT)).result.current!)
    }
  })

  it.each(CLEARED)('a panel row reaches the item beside a cleared %s', async (_n, chat, live) => {
    seed(HOME)
    hostAnswering(live)
    const show = vi.fn()
    openNeedsYouItem(BOT, item(chat), show)
    expect(show).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(focusedChat()).toBe(live))
  })

  it('never reopens a closed chat: the item opens beside the open chat its answer goes to', async () => {
    seed(HOME)
    hostAnswering('home-chat')
    const show = vi.fn()
    openNeedsYouItem(BOT, item({ id: 'closed-chat' }), show)
    await vi.waitFor(() => expect(focusedChat()).toBe('home-chat'))
    expect(show).toHaveBeenCalledTimes(1)
    expect(calls('agentSession.reveal')).toEqual([{ sessionId: 'home-chat' }])
  })

  it('opens the item without a chat when the host cannot say which one', async () => {
    seed(HOME)
    hostAnswering()
    const show = vi.fn()
    openNeedsYouItem(BOT, item({ id: 'chat-q' }), show)
    expect(show).toHaveBeenCalledTimes(1)
    await settle()
    openBotItemInItsChat(BOT, item({ id: 'chat-q' }), null, true)
    await vi.waitFor(() => expect(requestedItem()).toBe('item-12'))
    await settle()
    expect(calls('bots.items.chatOpenTarget')).toHaveLength(2)
    expect(focusedChat()).toBe('chat-b')
    expect(calls('agentSession.reveal')).toEqual([])
  })

  it.each(['refused', 'unreachable'] as const)(
    '%s: a failed open still opens the item, leaves the front chat and says nothing',
    async (reveal) => {
      seed(HOME)
      hostAnswering('chat-q', reveal)
      const show = vi.fn()
      openNeedsYouItem(BOT, item({ id: 'chat-q' }), show)
      expect(show).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => expect(calls('agentSession.reveal')).toHaveLength(1))
      await settle()
      openBotItemInItsChat(BOT, item({ id: 'chat-q' }), null, true)
      await vi.waitFor(() => expect(requestedItem()).toBe('item-12'))
      await vi.waitFor(() => expect(calls('agentSession.reveal')).toHaveLength(2))
      await settle()
      expect(focusedChat()).toBe('chat-b')
      expect(toast.error).not.toHaveBeenCalled()
      expect(toast.info).not.toHaveBeenCalled()
      expect(toast.custom).not.toHaveBeenCalled()
    }
  )

  it.each(['bots.items.chatOpenTarget', 'agentSession.reveal'])(
    'never moves the chat once the user picked another tab during %s',
    async (held) => {
      const tabs = seed(HOME)
      hostAnswering('chat-q')
      const resolve = holdHost(held)
      const show = vi.fn()
      openNeedsYouItem(BOT, item({ id: 'chat-q' }), show)
      await vi.waitFor(() => expect(calls(held)).toHaveLength(1))
      useAppStore.getState().activateTab(tabs.a, { worktreeId: HOME })
      resolve()
      await settle()
      expect(show).toHaveBeenCalledTimes(1)
      expect(focusedChat()).toBe('chat-a')
    }
  )

  it.each([
    ['another item', () => openBotItem(BOT, 'item-13'), 'item-13'],
    ['Back', () => supersedeItemOpen(), 'item-12']
  ])(
    'Activity shows the item while its host is silent, and %s stops the chat',
    async (_n, leave, shown) => {
      seed(ELSEWHERE)
      hostAnswering('chat-q')
      const resolve = holdHost('bots.items.chatOpenTarget')
      openBotItemInItsChat(BOT, item({ id: 'chat-q' }), null, true)
      await vi.waitFor(() => expect(requestedItem()).toBe('item-12'))
      expect(calls('bots.items.chatOpenTarget')).toHaveLength(1)
      leave()
      resolve()
      await settle()
      expect(focusedChat()).toBe('chat-b')
      expect(requestedItem()).toBe(shown)
    }
  )

  describe.each(['bots.items.chatOpenTarget', 'agentSession.reveal'])('during %s', (held) => {
    /** A panel row's chat still opening, with the panel's column and chat B's field on screen. */
    async function pendingOpen() {
      seed(HOME)
      useAppStore.setState({ rightSidebarOpen: true, rightSidebarEffectiveTab: 'bot-activity' })
      hostAnswering('chat-q')
      const release = holdHost(held)
      const field = document.body.appendChild(document.createElement('textarea'))
      const column = document.body.appendChild(document.createElement('div'))
      column.dataset.rightSidebarPanelColumn = ''
      const reclaim = vi.fn()
      onTestFinished(
        registerNativeChatComposerReclaim(structuredAgentSessionTabId('chat-q'), reclaim, null)
      )
      openNeedsYouItem(BOT, item({ id: 'chat-q' }), vi.fn())
      await vi.waitFor(() => expect(calls(held)).toHaveLength(1))
      const answer = async (): Promise<void> => {
        release()
        await settle()
      }
      return { field, column, reclaim, answer }
    }

    it.each<[string, (field: HTMLElement) => void]>([
      ['a press', (field) => field.dispatchEvent(new Event('pointerdown', { bubbles: true }))],
      ['a key', (field) => field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }))],
      ['closing the sidebar', () => useAppStore.getState().setRightSidebarOpen(false)],
      [
        'another sidebar tab',
        () => useAppStore.getState().setRightSidebarEffectiveTab('source-control')
      ]
    ])('%s back at chat B keeps it in front with focus', async (_name, leave) => {
      const { field, reclaim, answer } = await pendingOpen()
      field.focus()
      leave(field)
      await answer()
      expect(focusedChat()).toBe('chat-b')
      expect(document.activeElement).toBe(field)
      expect(reclaim).not.toHaveBeenCalled()
    })

    it("working in the item's panel, or its reply keys, still brings its chat forward", async () => {
      const { column, answer } = await pendingOpen()
      column.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      column.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }))
      document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }))
      await answer()
      expect(focusedChat()).toBe('chat-q')
    })
  })

  it('a chat open only in a twin row leaves the window on the bot Home with its item', async () => {
    seed(HOME)
    const twin = `folder:shared~share1~${HOME_ID}`
    useAppStore.getState().createUnifiedTab(twin, 'agent-session', {
      id: 'twin-tab',
      entityId: 'chat-q',
      agentSessionAgent: 'claude',
      label: 'Chat'
    })
    hostAnswering('chat-q')
    const show = vi.fn()
    openNeedsYouItem(BOT, item({ id: 'chat-q' }), show)
    expect(show).toHaveBeenCalledTimes(1)
    await settle()
    openBotItemInItsChat(BOT, item({ id: 'chat-q' }), null, true)
    await vi.waitFor(() => expect(requestedItem()).toBe('item-12'))
    await settle()
    expect(calls('bots.items.chatOpenTarget')).toHaveLength(2)
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    expect(focusedChat()).toBe('chat-b')
  })
})

describe('Activity → Open in bot', () => {
  it('from another workspace, brings chat A forward and opens the item beside it', async () => {
    const tabs = seed(ELSEWHERE)
    const reclaim = vi.fn()
    const unregister = registerNativeChatComposerReclaim(tabs.a, reclaim, null)
    const row = activityRow()
    openBotItemInItsChat(BOT, item(), row, true)
    await vi.waitFor(() => expect(requestedItem()).toBe('item-12'))
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    expect(focusedChat()).toBe('chat-a')
    expect(requestedTrigger()).toBe(row)
    // Its open tab names the live chat: the host isn't asked.
    expect(calls('bots.items.chatOpenTarget')).toEqual([])
    // Activation left focus for the item: A's composer was never asked to take it.
    expect(reclaim).not.toHaveBeenCalled()
    unregister()
  })

  it('from another workspace, for a paired server bot whose Home admission switches workspace', async () => {
    const tabs = seed(ELSEWHERE)
    const open = heldOpen()
    openBotItemInItsChat(PAIRED_BOT, item(), null, true)
    await settle()
    // Admission shows Home outside the open's navigation, which replaces its watch.
    useAppStore.getState().setActiveWorktree(HOME)
    expect(open.intent().moved()).toBe(true)
    open.place(tabs.a)
    open.resolve(true)
    await settle()
    expect(focusedChat()).toBe('chat-a')
    expect(requestedItem(PAIRED_BOT)).toBe('item-12')
  })

  it('opens nothing when the user moved to another chat before the open finished', async () => {
    const tabs = seed(ELSEWHERE)
    const open = heldOpen()
    openBotItemInItsChat(BOT, item(), null, true)
    await settle()
    open.place(tabs.a)
    useAppStore.getState().activateTab(tabs.b, { worktreeId: HOME })
    open.resolve(true)
    await settle()
    expect(focusedChat()).toBe('chat-b')
    expect(requestedItem()).toBeNull()
  })

  it('opens nothing for an older click once a newer sidebar open started', async () => {
    const tabs = seed(ELSEWHERE)
    const open = heldOpen()
    openBotItemInItsChat(BOT, item(), null, true)
    await settle()
    heldOpen()
    openBotItemInItsChat(BOT, item({ id: 'chat-b' }), null, true)
    open.place(tabs.a)
    open.resolve(true)
    await settle()
    expect(requestedItem()).toBeNull()
  })

  it('with A already in front, opens the item without opening the chat again', async () => {
    const tabs = seed(HOME)
    useAppStore.getState().activateTab(tabs.a, { worktreeId: HOME })
    const open = vi.fn(async () => true)
    mocks.openChat = open
    const row = activityRow()
    openBotItemInItsChat(BOT, item(), row, true)
    await vi.waitFor(() => expect(requestedItem()).toBe('item-12'))
    expect(open).not.toHaveBeenCalled()
    expect(requestedTrigger()).toBe(row)
  })

  it("a newer open of the shown chat's item stops an older chat still restoring", async () => {
    seed(HOME)
    const open = heldOpen()
    openBotItemInItsChat(BOT, item(), null, true)
    await settle()
    openBotItemInItsChat(BOT, { ...item({ id: 'chat-b' }), uid: 'item-13' }, null, true)
    await vi.waitFor(() => expect(requestedItem()).toBe('item-13'))
    // A's activation lands only while its open is still wanted.
    expect(open.intent().moved()).toBe(true)
    open.resolve(false)
    await settle()
    expect(focusedChat()).toBe('chat-b')
    expect(requestedItem()).toBe('item-13')
  })

  it('keeps the Home route for a kept row that no longer needs an answer', async () => {
    seed(ELSEWHERE)
    const open = vi.fn(async () => true)
    mocks.openChat = open
    openBotItemInItsChat(BOT, item(), null, false)
    await vi.waitFor(() => expect(requestedItem()).toBe('item-12'))
    expect(open).not.toHaveBeenCalled()
  })

  it("a panel click on the shown chat's item stops an Activity open still restoring another chat", async () => {
    const tabs = seed(HOME)
    const open = heldOpen()
    openBotItemInItsChat(BOT, item(), null, true)
    await settle()
    // A paired Home admission hands the restore to activation's own watch.
    const activation = watchChatOpenIntent('activation of A')
    const showB = vi.fn()
    openNeedsYouItem(BOT, { ...item({ id: 'chat-b' }), uid: 'item-13' }, showB)
    expect(showB).toHaveBeenCalledTimes(1)
    // A lands only while its activation is still wanted.
    if (!activation.moved()) {
      open.place(tabs.a)
    }
    activation.stop()
    open.resolve(true)
    await settle()
    expect(focusedChat()).toBe('chat-b')
    expect(requestedItem()).toBeNull()
  })

  it('shows no Activity item once a newer panel item open started, even if its chat landed', async () => {
    const tabs = seed(ELSEWHERE)
    const open = heldOpen()
    openBotItemInItsChat(BOT, item(), null, true)
    await settle()
    open.place(tabs.a)
    supersedeItemOpen()
    open.resolve(true)
    await settle()
    expect(requestedItem()).toBeNull()
  })

  it('keeps the single Home route when another window shows the chat', async () => {
    const tabs = seed(ELSEWHERE)
    const tabA = useAppStore
      .getState()
      .unifiedTabsByWorktree[HOME]!.find((tab) => tab.id === tabs.a)!
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: 'win-2',
            windowNumber: 2,
            claims: [{ kind: 'group', hostId: 'local', workspaceKey: HOME, groupId: tabA.groupId }]
          }
        ],
        ownerByWorkspace: {},
        splitByWorkspace: {
          [workspaceIdentityOf('local', HOME)]: [
            { windowKey: 'win-2', tabIds: [tabs.a], agentSessionIds: ['chat-a'] }
          ]
        }
      },
      { hydrated: true }
    )
    const open = vi.fn(async () => true)
    mocks.openChat = open
    openBotItemInItsChat(BOT, item(), null, true)
    await vi.waitFor(() => expect(requestedItem()).toBe('item-12'))
    expect(open).not.toHaveBeenCalled()
  })
})

describe('panel Needs you row', () => {
  it("a newer row whose chat is already shown wins: A's open stops", async () => {
    seed(HOME)
    const open = heldOpen()
    const showB = vi.fn()
    openNeedsYouItem(BOT, item(), vi.fn())
    await settle()
    openNeedsYouItem(BOT, item({ id: 'chat-b' }), showB)
    expect(showB).toHaveBeenCalledTimes(1)
    expect(open.intent().moved()).toBe(true)
  })

  it('cancelling never stops a newer, unrelated chat open', async () => {
    seed(HOME)
    heldOpen()
    openNeedsYouItem(BOT, item(), vi.fn())
    await settle()
    const newer = watchChatOpenIntent('another chat')
    supersedeItemOpen()
    expect(newer.moved()).toBe(false)
    newer.stop()
  })

  it('brings A forward from another split: focusing that split is the open itself', async () => {
    const tabs = seed(HOME)
    const store = useAppStore.getState()
    const left = store.groupsByWorktree[HOME]![0]!.id
    const right = store.createEmptySplitGroup(HOME, left, 'right')!
    store.moveUnifiedTabToGroup(tabs.a, right)
    store.focusGroup(HOME, left)
    store.activateTab(tabs.b, { worktreeId: HOME })
    expect(focusedChat()).toBe('chat-b')
    openNeedsYouItem(BOT, item(), vi.fn())
    await vi.waitFor(() => expect(focusedChat()).toBe('chat-a'))
  })

  it('still yields to a split the user focuses while the open is in flight', async () => {
    const tabs = seed(HOME)
    const store = useAppStore.getState()
    const left = store.groupsByWorktree[HOME]![0]!.id
    const right = store.createEmptySplitGroup(HOME, left, 'right')!
    store.moveUnifiedTabToGroup(tabs.file, right)
    store.focusGroup(HOME, left)
    store.activateTab(tabs.b, { worktreeId: HOME })
    const open = heldOpen()
    openNeedsYouItem(BOT, item(), vi.fn())
    await settle()
    useAppStore.getState().focusGroup(HOME, right)
    expect(open.intent().moved()).toBe(true)
  })

  it("treats A's tab as in front whether it is keyed by the chat's root or its /clear successor", () => {
    seed(HOME)
    mocks.chats = [{ chatId: 'chat-b', liveSessionId: 'chat-b-cleared' }]
    const open = vi.fn(async () => true)
    mocks.openChat = open
    const show = vi.fn()
    openNeedsYouItem(BOT, item({ id: 'chat-b' }), show)
    expect(show).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
  })

  it('opens at once, with no chat open, for a non-chat tab or A already in front', () => {
    const tabs = seed(HOME)
    const open = vi.fn(async () => true)
    mocks.openChat = open
    const show = vi.fn()
    useAppStore.getState().activateTab(tabs.file, { worktreeId: HOME })
    openNeedsYouItem(BOT, item(), show)
    useAppStore.getState().activateTab(tabs.a, { worktreeId: HOME })
    openNeedsYouItem(BOT, item(), show)
    expect(show).toHaveBeenCalledTimes(2)
    expect(open).not.toHaveBeenCalled()
  })
})

describe('composer focus while an item opens', () => {
  /** The real reveal hook over one chat's composer, on a frame the test runs. */
  function chatPane(tabId: string): {
    reveal: (args: { isVisible: boolean; composerReady: boolean }) => void
    focused: () => boolean
  } {
    const root = document.body.appendChild(document.createElement('div'))
    const composer = root.appendChild(document.createElement('button'))
    const frames: (() => void)[] = []
    const { rerender } = renderHook(
      (args: { isVisible: boolean; composerReady: boolean }) =>
        useNativeChatComposerRevealFocus({
          ...args,
          tabId,
          rootRef: { current: root },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reveal calls only these.
          composerRef: useRef({
            focus: () => (composer.focus(), true),
            contains: (node: Node | null) => composer.contains(node),
            acceptsText: () => true
          } as unknown as NativeChatComposerHandle),
          isFocusedGroup: true,
          scheduleFrame: (frame) => frames.push(frame)
        }),
      { initialProps: { isVisible: false, composerReady: false } }
    )
    return {
      reveal: (args) => {
        rerender(args)
        frames.splice(0).forEach((frame) => frame())
      },
      focused: () => document.activeElement === composer
    }
  }

  function openItemPane(): HTMLElement {
    const pane = document.body.appendChild(document.createElement('div'))
    pane.dataset.botItemPane = ''
    pane.tabIndex = -1
    return pane
  }

  it("the item's chat mounting late leaves focus on the item; a keyboard switch, even back, takes it", async () => {
    const tabs = seed(HOME)
    const paneA = chatPane(tabs.a)
    const paneB = chatPane(tabs.b)
    const itemPane = openItemPane()
    const switchTo = (id: string, tabId: string): void =>
      activateCyclableTab(useAppStore.getState(), { type: 'agent-session', id, tabId })
    openNeedsYouItem(BOT, item(), () => itemPane.focus())
    await vi.waitFor(() => expect(focusedChat()).toBe('chat-a'))
    await settle()
    paneA.reveal({ isVisible: true, composerReady: false })
    paneA.reveal({ isVisible: true, composerReady: true })
    expect(document.activeElement).toBe(itemPane)

    switchTo('chat-b', tabs.b)
    paneA.reveal({ isVisible: false, composerReady: true })
    paneB.reveal({ isVisible: true, composerReady: true })
    expect(paneB.focused()).toBe(true)
    itemPane.focus()
    switchTo('chat-a', tabs.a)
    paneA.reveal({ isVisible: true, composerReady: true })
    expect(paneA.focused()).toBe(true)
  })

  it("leaving the item's chat before its composer mounts ends its reveal", async () => {
    const tabs = seed(HOME)
    const paneA = chatPane(tabs.a)
    const itemPane = openItemPane()
    openNeedsYouItem(BOT, item(), () => itemPane.focus())
    await vi.waitFor(() => expect(focusedChat()).toBe('chat-a'))
    await settle()
    const store = useAppStore.getState()
    activateCyclableTab(store, { type: 'agent-session', id: 'chat-b', tabId: tabs.b })
    activateCyclableTab(store, { type: 'agent-session', id: 'chat-a', tabId: tabs.a })
    paneA.reveal({ isVisible: true, composerReady: true })
    expect(paneA.focused()).toBe(true)
  })

  it("a tab click that cancels the item's open gets its composer focus", async () => {
    const tabs = seed(HOME)
    heldOpen()
    const reclaim = vi.fn()
    const unregister = registerNativeChatComposerReclaim(tabs.a, reclaim, null)
    openNeedsYouItem(BOT, item(), vi.fn())
    await settle()
    requestNativeChatComposerFocus(tabs.a)
    expect(reclaim).not.toHaveBeenCalled()
    // The tab's own activation: it cancels the pending open, then asks for the composer.
    cancelPendingChatOpen()
    requestNativeChatComposerFocus(tabs.a)
    expect(reclaim).toHaveBeenCalledTimes(1)
    unregister()
  })

  it("drops only the item chat's activation focus, keeps appended text, and releases by identity", () => {
    const reclaimA = vi.fn()
    const reclaimC = vi.fn()
    const offA = registerNativeChatComposerReclaim('tab-a', reclaimA, null)
    const offC = registerNativeChatComposerReclaim('tab-c', reclaimC, null)
    const older = suppressComposerFocusForItemOpen((tab) => tab === 'tab-a')
    const newer = suppressComposerFocusForItemOpen((tab) => tab === 'tab-a')
    requestNativeChatComposerFocus('tab-a')
    requestNativeChatComposerFocus('tab-c')
    requestNativeChatComposerFocus('tab-a', { append: 'yes' })
    expect(reclaimA).toHaveBeenCalledTimes(1)
    expect(reclaimA).toHaveBeenLastCalledWith(false, [], { append: 'yes' })
    expect(reclaimC).toHaveBeenCalledTimes(1)
    // The older open finishing leaves the newer one's suppression in place.
    older()
    requestNativeChatComposerFocus('tab-a')
    expect(reclaimA).toHaveBeenCalledTimes(1)
    newer()
    requestNativeChatComposerFocus('tab-a')
    expect(reclaimA).toHaveBeenCalledTimes(2)
    offA()
    offC()
  })
})
