import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../src/shared/bots/items/bot-item.test-fixture'
import { itemChatTarget } from '../bots/items/item-chat-target'
import {
  createFakeRpcClient,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { openBotChatTab, type BotChatTabScope } from './bot-chat-tab-open'
import { makeRouteBot } from './mobile-session-bot.test-fixture'
import { useMobileStructuredSessionOpening } from './use-mobile-structured-session-opening'

vi.mock('../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: 'update', action: null })
}))
vi.mock('../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => undefined
}))
vi.mock('../navigation/workspace-route-handoff', () => {
  const router = { push: vi.fn(), replace: vi.fn() }
  return { useWorkspaceRouteHandoff: () => router }
})

const SIDE_TAB = { type: 'agent-session', id: 'tab-side', sessionId: 'side', agent: 'claude' }
const HOME_TAB = { type: 'agent-session', id: 'tab-home', sessionId: 'home', agent: 'claude' }
const DELETED_CHAT = itemChatTarget(
  makeTestBotItem(1, { chat: { id: 'deleted', kind: 'chat', title: 'Side', gone: true } })
)

let mounted: ReactTestRenderer | null = null
afterEach(() => {
  act(() => mounted?.unmount())
  mounted = null
})

/** A bot whose Home Chat never started, showing a side chat, with its deleted-chat item just tapped. */
function tapDeletedChatItem() {
  const client: FakeRpcClient = createFakeRpcClient()
  const switchSessionTab = vi.fn()
  const showToast = vi.fn()
  const selectedSessionTabIdRef = { current: SIDE_TAB.id }
  const session = {
    hostId: 'host-1',
    worktreeId: 'wt-1',
    client,
    connState: 'connected',
    showToast,
    switchSessionTab,
    tabSwitchSeqRef: { current: 0 },
    activeSessionTabIdRef: { current: SIDE_TAB.id },
    selectedSessionTabIdRef,
    pendingSelectionRef: { current: null },
    sessionTabsRef: { current: [SIDE_TAB] }
  }
  const routeBot = makeRouteBot()
  let openNativeSession!: BotChatTabScope['openNativeSession']
  function Harness() {
    openNativeSession = useMobileStructuredSessionOpening(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every property the opening hook reads.
      session as unknown as Parameters<typeof useMobileStructuredSessionOpening>[0]
    )
    return null
  }
  act(() => {
    mounted = create(createElement(Harness))
  })
  const scope = {
    client,
    routeBot: { ...routeBot, bot: { ...routeBot.bot, chatSessionId: null } },
    sessionTabs: [SIDE_TAB],
    activeSessionTabId: SIDE_TAB.id,
    switchSessionTab,
    openNativeSession,
    worktreeId: 'wt-1'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every property openBotChatTab reads.
  openBotChatTab(DELETED_CHAT, scope as unknown as BotChatTabScope)
  const answer = (method: string, reply: Partial<RpcResponse>) =>
    act(async () => {
      const request = client.requests.at(-1)
      expect(request?.method).toBe(method)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller passes one whole reply variant.
      request?.resolve({ id: '1', ...reply } as RpcResponse)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  return { client, switchSessionTab, showToast, selectedSessionTabIdRef, answer }
}

it('starts and shows a Home Chat that never started', async () => {
  const tap = tapDeletedChatItem()
  expect(tap.client.requests.map((request) => request.args.slice(0, 2))).toEqual([
    ['bots.chat.open', { botId: 'bot-1' }]
  ])
  await tap.answer('bots.chat.open', { ok: true, result: { sessionId: 'home' } })
  await tap.answer('session.tabs.list', { ok: true, result: { tabs: [SIDE_TAB, HOME_TAB] } })
  await tap.answer('session.tabs.activate', { ok: true, result: {} })
  expect(tap.switchSessionTab).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: 'tab-home', sessionId: 'home' }),
    { activate: false }
  )
  expect(tap.showToast).not.toHaveBeenCalled()
})

it('keeps a tab picked while the Home Chat was starting', async () => {
  const tap = tapDeletedChatItem()
  tap.selectedSessionTabIdRef.current = 'tab-other'
  await tap.answer('bots.chat.open', { ok: true, result: { sessionId: 'home' } })
  expect(tap.client.requests).toHaveLength(1)
  expect(tap.switchSessionTab).not.toHaveBeenCalled()
})
