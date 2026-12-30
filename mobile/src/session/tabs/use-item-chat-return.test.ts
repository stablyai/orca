// Back from an item's chat must reopen the item once, never act on a step the owner has moved on from,
// and must not strand the screen when the computer refuses the tab it asks for under Items.
import { createElement, useEffect, useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/mount-fixture'
import { openBotChatTab, type BotChatTabScope } from '../bot-chat-tab-open'
import { useMobileStructuredSessionOpening } from '../use-mobile-structured-session-opening'
import { useMobileSessionContentCreateActions } from '../use-mobile-session-content-create-actions'
import type { MobileSessionTab, SessionTabsResult } from './mobile-session-tabs'
import { runAcceptedMobileSessionTabsEffects } from './mobile-session-tabs-accepted-effects'
import { MobileSessionTabsStreamHealth } from './mobile-session-tabs-stream-health'
import type { PendingSessionSelection } from './pending-session-selection'
import { settlePendingSelection } from './pending-session-tab-application'
import { useItemChatReturn } from './use-item-chat-return'
import { useMobileSessionTabSwitching } from './use-mobile-session-tab-switching'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})
// Only its notice and pushes are stood in for; the opener itself runs.
vi.mock('../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: '', action: null })
}))
vi.mock('../../platform/haptics/haptics', () => ({ triggerError: () => {} }))
vi.mock('../../navigation/workspace-route-handoff', () => ({
  useWorkspaceRouteHandoff: () => ({ push: () => {}, replace: () => {} })
}))

const chat = (id: string, sessionId = id): MobileSessionTab => ({
  type: 'agent-session',
  id,
  sessionId,
  agent: 'claude',
  title: id,
  isActive: false
})
const TABS = [chat('first'), chat('second'), chat('third')]

type ChatFile = { fileId: string; chatId: string }
type Screen = ReturnType<typeof useItemChatReturn> & {
  active: string | null
  seq: { current: number }
  pending: { current: PendingSessionSelection | null }
  selected: { current: string | null }
  /** A tab picked by hand, or moved to by the computer or a notification. */
  show: (tabId: string) => void
  /** The tab a list from the host leaves showing. */
  list: (tabId: string | null) => void
  setTabs: (tabs: MobileSessionTab[]) => void
  /** The file showing, and the chat it was opened from. */
  chatFile: ChatFile | null
  setChatFile: (chatFile: ChatFile | null) => void
  health: MobileSessionTabsStreamHealth<SessionTabsResult, MobileSessionTab>
  openNativeSession: ReturnType<typeof useMobileStructuredSessionOpening>
  /** `tappedLink` false is a connector's sign-in, which opens the same way. */
  openUrl: (url: string, tappedLink: boolean) => void
  /** A tab list from the computer. */
  receiveTabs: (tabs: MobileSessionTab[]) => void
  pick: (tab: MobileSessionTab) => void
}

let renderer: ReactTestRenderer | undefined
let screen: Screen

function mount(client: FakeRpcClient = createFakeRpcClient()): void {
  const Session = (): null => {
    const [tabs, setTabs] = useState<MobileSessionTab[]>(TABS)
    const [active, setActive] = useState<string | null>('first')
    const [chatFile, setChatFile] = useState<ChatFile | null>(null)
    // As the session screen does once another tab shows.
    if (chatFile && chatFile.fileId !== active) {
      setChatFile(null)
    }
    const activeRef = useRef(active)
    const tabsRef = useRef(tabs)
    useEffect(() => {
      activeRef.current = active
      tabsRef.current = tabs
    })
    const seq = useRef(0)
    const selected = useRef<string | null>('first')
    const pending = useRef<PendingSessionSelection | null>(null)
    type Scope = Parameters<typeof useMobileSessionTabSwitching>[0]
    const [health] = useState(
      () =>
        new MobileSessionTabsStreamHealth<SessionTabsResult, MobileSessionTab>({
          client,
          scope: 'id:w1',
          apply: (result, source) => {
            settlePendingSelection(
              mountFixture<Parameters<typeof settlePendingSelection>[0]>({
                tabState: { selectedSessionTabIdRef: selected },
                selection: { pendingSelectionRef: pending },
                nativeChat: {},
                creation: {},
                connectionRefs: {},
                subscriptions: {}
              }),
              result,
              result.tabs,
              source
            )
            setActive(selected.current)
            return { accepted: true, effectiveTabs: result.tabs }
          },
          consumeAccepted: () => {},
          hasRecoveryNeed: () => pending.current !== null
        })
    )
    const tabState = mountFixture<Scope['tabState']>({
      sessionTabs: tabs,
      sessionTabsRef: tabsRef,
      activeSessionTabId: active,
      setActiveSessionTabId: setActive,
      setActiveHandle: () => {},
      activeSessionTabIdRef: activeRef,
      selectedSessionTabIdRef: selected,
      tabSwitchSeqRef: seq
    })
    const [refs] = useState(() => ({
      pendingBrowserFocusPageIdRef: { current: null },
      switchSessionTabRef: { current: null },
      handleCreateBrowserRef: { current: null },
      linkTabRef: { current: { pageId: null, onShow: null } }
    }))
    const selection = mountFixture<Scope['selection']>({
      ...refs,
      activeSessionTab: tabs.find((tab) => tab.id === active) ?? null,
      activeHandleRef: { current: null },
      activeSessionTabTypeRef: { current: null },
      pendingSelectionRef: pending
    })
    const tabSwitching = useMobileSessionTabSwitching(
      mountFixture<Scope>({
        route: { worktreeId: 'w1' },
        connection: { client },
        tabState,
        selection,
        documents: { markdownDocs: new Map(), fileDocs: new Map() },
        creation: { setPendingTab: () => {} },
        panes: {},
        streams: { terminalDiagnosticsRef: { current: { tabSwitch: () => {} } } },
        feedback: {},
        subscriptions: { awaitingInitialRouteOpenRef: { current: false } },
        terminalSubscriber: {},
        tabApplication: {},
        documentReaders: {},
        tabReconciliation: { fetchSessionTabs: (source) => health.requestReconciliation(source) }
      })
    )
    const openNativeSession = useMobileStructuredSessionOpening(
      mountFixture<Parameters<typeof useMobileStructuredSessionOpening>[0]>({
        route: { hostId: 'host', worktreeId: 'w1' },
        connection: { client, connState: 'connected' },
        tabState,
        selection,
        feedback: { showToast: () => {} },
        tabSwitching
      })
    )
    useMobileSessionContentCreateActions(
      mountFixture<Parameters<typeof useMobileSessionContentCreateActions>[0]>({
        route: { hostId: 'host', worktreeId: 'w1' },
        connection: { client },
        tabState,
        selection,
        creation: {
          setCreatingBrowser: () => {},
          setCreateError: () => {},
          setPendingTab: () => {}
        },
        hostFeatures: { browserScreencastSupportedRef: { current: true } },
        feedback: { showToast: () => {}, scheduleDelayedAction: () => {} },
        tabReconciliation: {
          fetchSessionTabs: () => Promise.resolve(),
          fetchPendingBrowserSessionTabs: () => Promise.resolve()
        }
      })
    )
    const back = useItemChatReturn(
      { tabState, selection, tabSwitching },
      (chatFile?.fileId === active && tabs.find((tab) => tab.id === chatFile.chatId)) || null,
      setChatFile
    )
    screen = {
      ...back,
      active,
      seq,
      pending,
      selected,
      show: (tabId) => {
        seq.current += 1
        pending.current = { kind: 'tab', tabId }
        setActive(tabId)
      },
      list: setActive,
      setTabs,
      chatFile,
      setChatFile,
      health,
      openNativeSession,
      openUrl: (url, tappedLink) =>
        void selection.handleCreateBrowserRef.current?.(url, undefined, tappedLink),
      receiveTabs: (next) => {
        setTabs(next)
        tabsRef.current = next
        // As the session screen does at once when the tab showing is gone.
        if (!next.some((tab) => tab.id === activeRef.current)) {
          activeRef.current = next[0]?.id ?? null
          setActive(activeRef.current)
        }
        runAcceptedMobileSessionTabsEffects<MobileSessionTab>({
          effectiveTabs: next,
          source: 'stream',
          getPendingBrowserPageId: () => selection.pendingBrowserFocusPageIdRef.current,
          clearPendingBrowserPageId: () => {
            selection.pendingBrowserFocusPageIdRef.current = null
          },
          activateBrowserTab: (tab) => selection.switchSessionTabRef.current?.(tab),
          markActiveMarkdownStale: () => {}
        })
      },
      pick: tabSwitching.switchSessionTab
    }
    return null
  }
  act(() => {
    renderer = create(createElement(Session))
  })
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

const reopened: string[] = []
/** Taps an item's chat, which opens over the tab showing. */
function openChat(item: string, id: string): void {
  act(() => {
    screen.rememberItemChat(
      { id, sessionId: id },
      { only: false, reopen: () => reopened.push(item) }
    )
    screen.show(id)
  })
}
const back = (): void => {
  act(() => screen.returnToItem())
}

/** Taps another chat in the chat showing, through the real opener. */
async function tapChat(sessionId: string): Promise<void> {
  await act(async () => {
    void screen.openNativeSession(
      { kind: 'history', structuredSession: { sessionId, workspaceId: 'w1' } },
      { onOpened: (opened) => screen.rememberItemChat(opened, null) }
    )
    await new Promise((resolve) => setImmediate(resolve))
  })
}
/** The computer answers the newest request, which must be `method`. */
async function answer(client: FakeRpcClient, method: string, result: unknown = {}): Promise<void> {
  const request = client.requests.at(-1)!
  expect(request.method).toBe(method)
  await act(async () => {
    request.resolve(rpcSuccess('1', result))
    await new Promise((resolve) => setImmediate(resolve))
  })
}

/** Opens a url and returns the browser tab the computer makes for it. */
async function openUrl(
  client: FakeRpcClient,
  { tappedLink = true, named }: { tappedLink?: boolean; named?: string } = {}
): Promise<Extract<MobileSessionTab, { type: 'browser' }>> {
  await act(async () => {
    screen.openUrl('https://example.com/pull/1', tappedLink)
    await new Promise((resolve) => setImmediate(resolve))
  })
  const request = client.requests.at(-1)!
  expect(request.method).toBe('browser.tabCreate')
  const params = request.args[1]
  const page = params && typeof params === 'object' && 'page' in params ? String(params.page) : ''
  return mountFixture<Extract<MobileSessionTab, { type: 'browser' }>>({
    type: 'browser',
    id: 'link',
    title: 'Pull request',
    browserPageId: named ?? page,
    isActive: false
  })
}

it('returns from a tapped link to the tab it was in, whichever way its tab arrives', async () => {
  const client = createFakeRpcClient()
  mount(client)
  // In a tab list, before the create answers.
  const link = await openUrl(client)
  expect([screen.active, screen.canReturnToItem]).toEqual(['first', false])
  act(() => screen.receiveTabs([...TABS, link]))
  expect([screen.active, screen.holdsBack]).toEqual(['link', true])
  back()
  expect([screen.active, screen.canReturnToItem]).toEqual(['first', false])

  // Already listed when the create answers, by an older computer that names the page itself.
  const other = createFakeRpcClient()
  act(() => renderer?.unmount())
  mount(other)
  const named = await openUrl(other, { named: 'named-by-computer' })
  act(() => screen.receiveTabs([...TABS, named]))
  expect(screen.active).toBe('first')
  await answer(other, 'browser.tabCreate', { browserPageId: 'named-by-computer' })
  expect([screen.active, screen.holdsBack]).toEqual(['link', true])
})

it('goes back through a link, an item and a chat, skipping a tab closed before the link', async () => {
  const client = createFakeRpcClient()
  mount(client)
  reopened.length = 0
  await tapChat('second')
  await answer(client, 'session.tabs.activate')
  openChat('item', 'third')
  const link = await openUrl(client)
  act(() => screen.receiveTabs([...TABS, link]))
  back()
  expect([reopened, screen.active, screen.canReturnToItem]).toEqual([[], 'third', true])
  back()
  expect([reopened, screen.active, screen.canReturnToItem]).toEqual([['item'], 'second', true])
  back()
  expect([screen.active, screen.canReturnToItem]).toEqual(['first', false])

  // Tapped in the second chat, which then closes.
  act(() => renderer?.unmount())
  const other = createFakeRpcClient()
  mount(other)
  await tapChat('second')
  await answer(other, 'session.tabs.activate')
  const later = await openUrl(other)
  act(() => screen.receiveTabs([...TABS, later]))
  act(() => screen.setTabs([TABS[0]!, TABS[2]!, later]))
  expect([screen.active, screen.holdsBack]).toEqual(['link', true])
  back()
  expect([screen.active, screen.canReturnToItem]).toEqual(['first', false])
})

it('saves no way back when the tab a link was tapped in is gone as the link shows', async () => {
  const client = createFakeRpcClient()
  mount(client)
  act(() => screen.show('second'))
  const link = await openUrl(client)
  // One list both drops that tab and brings the link's.
  act(() => screen.receiveTabs([TABS[0]!, TABS[2]!, link]))
  expect([screen.active, screen.canReturnToItem]).toEqual(['link', false])
  // Listed again, it is no way back: none was saved.
  act(() => screen.setTabs([...TABS, link]))
  expect([screen.canReturnToItem, screen.holdsBack]).toEqual([false, false])
})

it('ends the way back once another page takes over the link tab, not as its own page moves', async () => {
  const client = createFakeRpcClient()
  mount(client)
  const link = await openUrl(client)
  act(() => screen.receiveTabs([...TABS, link]))
  act(() => screen.setTabs([...TABS, { ...link, url: 'https://example.com/pull/2' }]))
  expect([screen.canReturnToItem, screen.holdsBack]).toEqual([true, true])
  act(() => screen.setTabs([...TABS, { ...link, browserPageId: 'other-page' }]))
  expect([screen.active, screen.canReturnToItem, screen.holdsBack]).toEqual(['link', false, false])
})

it('returns from a link in a file with the way back to its chat, and to the item behind that', async () => {
  const client = createFakeRpcClient()
  mount(client)
  openChat('item', 'second')
  act(() => {
    screen.setChatFile({ fileId: 'third', chatId: 'second' })
    screen.show('third')
  })
  const link = await openUrl(client)
  act(() => screen.receiveTabs([...TABS, link]))
  expect([screen.active, screen.chatFile, screen.holdsBack]).toEqual(['link', null, true])
  back()
  expect([screen.active, screen.chatFile, screen.canReturnToItem]).toEqual([
    'third',
    { fileId: 'third', chatId: 'second' },
    true
  ])
})

it('saves no way back once the owner moves on, or for a sign-in opened the same way', async () => {
  const client = createFakeRpcClient()
  mount(client)
  const late = await openUrl(client)
  act(() => screen.pick(TABS[1]!))
  act(() => screen.receiveTabs([...TABS, late]))
  expect(screen.active).toBe('second')
  // Picked by hand later, it is a tab like any other.
  act(() => screen.pick(late))
  expect([screen.active, screen.canReturnToItem]).toEqual(['link', false])

  act(() => renderer?.unmount())
  const other = createFakeRpcClient()
  mount(other)
  const signIn = await openUrl(other, { tappedLink: false })
  act(() => screen.receiveTabs([...TABS, signIn]))
  expect([screen.active, screen.holdsBack]).toEqual(['link', false])
})

it('returns to the chat another was opened from, only while that chat is there', async () => {
  const client = createFakeRpcClient()
  mount(client)
  await tapChat('second')
  // Still opening: nothing changes.
  expect([screen.active, screen.canReturnToItem]).toEqual(['first', false])
  await answer(client, 'session.tabs.activate')
  expect([screen.active, screen.holdsBack]).toEqual(['second', true])
  // The chat already showing adds no step, and docked Items hide no chat.
  await tapChat('second')
  await answer(client, 'session.tabs.activate')
  act(() => screen.endDockedItemChats())
  back()
  expect([screen.active, screen.canReturnToItem]).toEqual(['first', false])

  await tapChat('third')
  await answer(client, 'session.tabs.activate')
  expect(screen.canReturnToItem).toBe(true)
  // Its earlier chat closed, Back would do nothing.
  act(() => screen.setTabs([TABS[1]!, TABS[2]!]))
  expect([screen.canReturnToItem, screen.holdsBack]).toEqual([false, false])
})

it('skips an earlier chat that was closed, but forgets none over a partial tab list', async () => {
  const client = createFakeRpcClient()
  mount(client)
  for (const id of ['second', 'third']) {
    await tapChat(id)
    await answer(client, 'session.tabs.activate')
  }
  // A reconnect's list may lack both earlier chats for a moment.
  act(() => screen.setTabs([TABS[2]!]))
  expect(screen.canReturnToItem).toBe(false)
  act(() => screen.setTabs([TABS[0]!, TABS[2]!]))
  expect(screen.holdsBack).toBe(true)
  back()
  expect([screen.active, screen.canReturnToItem]).toEqual(['first', false])

  // With only the chat showing left to go back to, Back would do nothing.
  act(() => screen.setTabs(TABS))
  for (const id of ['second', 'first']) {
    await tapChat(id)
    await answer(client, 'session.tabs.activate')
  }
  expect(screen.canReturnToItem).toBe(true)
  act(() => screen.setTabs([TABS[0]!, TABS[2]!]))
  expect(screen.canReturnToItem).toBe(false)
})

it('returns from an opened chat the tab list lacks, holding native Back once it is drawn', async () => {
  const client = createFakeRpcClient()
  mount(client)
  act(() => screen.setTabs([TABS[0]!]))
  await tapChat('second')
  await answer(client, 'session.tabs.list', { tabs: TABS })
  await answer(client, 'session.tabs.activate')
  expect([screen.active, screen.canReturnToItem, screen.holdsBack]).toEqual(['second', true, false])
  act(() => screen.setTabs(TABS))
  expect(screen.holdsBack).toBe(true)
})

it('drops a chat still opening when Back reopens the item', async () => {
  const client = createFakeRpcClient()
  mount(client)
  reopened.length = 0
  // The item's chat was already showing, so Back switches no tab.
  openChat('item', 'first')
  await tapChat('third')
  back()
  await answer(client, 'session.tabs.activate')
  expect([reopened, screen.active, screen.canReturnToItem]).toEqual([['item'], 'first', false])
})

it('goes back through each round, keeping the last five', () => {
  mount()
  reopened.length = 0
  openChat('item 1', 'second')
  openChat('item 2', 'third')
  back()
  expect([reopened, screen.active, screen.canReturnToItem]).toEqual([['item 2'], 'second', true])
  back()
  expect([reopened, screen.active, screen.canReturnToItem]).toEqual([
    ['item 2', 'item 1'],
    'first',
    false
  ])

  reopened.length = 0
  for (const round of [1, 2, 3, 4, 5, 6]) {
    openChat(`round ${round}`, round % 2 ? 'second' : 'first')
  }
  for (let presses = 0; presses < 6; presses += 1) {
    back()
  }
  expect(reopened).toEqual(['round 6', 'round 5', 'round 4', 'round 3', 'round 2'])
})

it('returns only once the chat shows, not while it opens or after a refusal', () => {
  mount()
  type Options = Parameters<BotChatTabScope['openNativeSession']>[1]
  const opens: Options[] = []
  const tapItemChat = (): void => {
    act(() =>
      openBotChatTab(
        { chatId: null, home: true },
        mountFixture<BotChatTabScope>({
          worktreeId: 'w1',
          client: createFakeRpcClient(),
          sessionTabs: TABS,
          activeSessionTabId: screen.active,
          routeBot: { bot: { id: 'bot', chatSessionId: null } },
          openNativeSession: async (_source, options) => {
            opens.push(options)
          }
        }),
        (opened) => screen.rememberItemChat(opened, { only: false, reopen: () => {} })
      )
    )
  }
  // Refused: the open ends without a chat.
  tapItemChat()
  expect(screen.canReturnToItem).toBe(false)

  // A Home Chat the tap started has no id until the host opens it.
  tapItemChat()
  expect(screen.canReturnToItem).toBe(false)
  act(() => {
    opens[1]!.onOpened!({ id: 'third', sessionId: 'third' })
    screen.show('third')
  })
  expect(screen.canReturnToItem).toBe(true)
})

it('keeps the item when its chat shows before the tab list has it', () => {
  mount()
  reopened.length = 0
  act(() => screen.setTabs([TABS[0]!]))
  openChat('item', 'second')
  // Still blank: the step is kept, but a freeze must leave native Back free.
  expect([screen.canReturnToItem, screen.holdsBack]).toEqual([true, false])
  act(() => screen.setTabs(TABS))
  expect([screen.canReturnToItem, screen.holdsBack]).toEqual([true, true])
  back()
  expect([reopened, screen.active]).toEqual([['item'], 'first'])

  // Back can also come before the list does.
  act(() => screen.setTabs([TABS[0]!]))
  openChat('item', 'second')
  back()
  expect([reopened, screen.active]).toEqual([['item', 'item'], 'first'])

  // Any other tab the list lacks is not the item's chat.
  openChat('item', 'second')
  act(() => screen.show('third'))
  expect(screen.canReturnToItem).toBe(false)
})

it('forgets the item once another tab shows or its chat is gone, but not under a file', () => {
  mount()
  openChat('item', 'second')
  act(() => {
    screen.setChatFile({ fileId: 'third', chatId: 'second' })
    screen.show('third')
  })
  expect(screen.canReturnToItem).toBe(true)
  act(() => {
    screen.setChatFile(null)
    screen.show('second')
  })
  expect(screen.canReturnToItem).toBe(true)
  // Even when the chat shows again.
  act(() => screen.show('first'))
  act(() => screen.show('second'))
  expect(screen.canReturnToItem).toBe(false)

  openChat('item', 'third')
  // /clear gives the same tab a new chat.
  act(() => screen.setTabs([TABS[0]!, TABS[1]!, chat('third', 'cleared')]))
  expect(screen.canReturnToItem).toBe(false)
})

it('keeps the item through a partial tab list, but not a chat closed and picked again', () => {
  mount()
  openChat('item', 'second')
  act(() => {
    screen.setTabs([TABS[0]!])
    screen.list('first')
  })
  expect(screen.canReturnToItem).toBe(false)
  act(() => {
    screen.setTabs(TABS)
    screen.list('second')
  })
  expect(screen.canReturnToItem).toBe(true)

  act(() => {
    screen.setTabs([TABS[0]!])
    screen.list('first')
  })
  act(() => {
    screen.setTabs(TABS)
    screen.show('second')
  })
  expect(screen.canReturnToItem).toBe(false)
})

it('settles a refused return on the chat it left, once Items no longer covers the session', async () => {
  const client = createFakeRpcClient()
  mount(client)
  openChat('item', 'second')
  // Covered: the session reads no tab list.
  act(() => screen.health.setReconciliationActive(false))
  back()
  expect(screen.active).toBe('first')
  await act(async () => {
    client.requests[0]!.resolve({
      id: '1',
      ok: false,
      error: { code: 'refused', message: 'refused' },
      _meta: { runtimeId: 'runtime-a' }
    })
  })
  expect(client.requests.map(({ method }) => method)).toEqual(['session.tabs.activate'])

  await act(async () => {
    screen.health.setReconciliationActive(true)
    void screen.health.requestReconciliation()
  })
  await act(async () => {
    client.requests[1]!.resolve(
      rpcSuccess('2', {
        worktree: 'w1',
        publicationEpoch: 'host:1',
        snapshotVersion: 1,
        activeTabId: 'second',
        activeTabType: 'agent-session',
        tabs: TABS.map((tab) => ({ ...tab, isActive: tab.id === 'second' }))
      })
    )
  })
  expect([screen.active, screen.pending.current, screen.canReturnToItem]).toEqual([
    'second',
    null,
    false
  ])
})
