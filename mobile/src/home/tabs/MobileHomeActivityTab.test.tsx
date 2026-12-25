import { createElement, Fragment, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotItem } from '../../../../src/shared/bots/items/bot-items'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { activityBotItemsQuery } from '../../activity/activity-bot-items-query'
import type { ActivityEntry } from '../../activity/activity-entries'
import type { AgentListRowHandlers } from '../../agents/MobileAgentListRows'
import type { PhoneBot } from '../../bots/core/host-bots-operations'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostQueryKey } from '../../query/host-query-key'
import type { HomeBotRow } from '../bots/home-bot-row-views'
import type { MobileHomeData } from '../use-mobile-home-data'

const renderedEntries: ActivityEntry[] = []
let loadingShown = false

vi.mock('react-native', async () => {
  const { createElement: h } = await import('react')
  function FlatList<T>(props: {
    data: readonly T[]
    keyExtractor?: (item: T, index: number) => string
    renderItem: (info: { item: T; index: number }) => ReactNode
    ListFooterComponent?: ReactNode
    ListEmptyComponent?: ReactNode
  }) {
    renderedEntries.length = 0
    return h(
      'FlatList',
      null,
      props.data.map((item, index) =>
        h(
          Fragment,
          { key: props.keyExtractor ? props.keyExtractor(item, index) : String(index) },
          props.renderItem({ item, index })
        )
      ),
      props.ListFooterComponent ?? null,
      props.data.length === 0 ? (props.ListEmptyComponent ?? null) : null
    )
  }
  return {
    Animated: { FlatList, Value: class {} },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => true }) },
    Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default },
    RefreshControl: () => null,
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    View: ({ children }: { children?: ReactNode }) => h('View', null, children)
  }
})

vi.mock('lucide-react-native', () => ({
  Bell: 'Bell',
  CheckCheck: 'CheckCheck',
  Ellipsis: 'Ellipsis',
  Trash2: 'Trash2'
}))
vi.mock('expo-network', () => ({}))
vi.mock('expo-notifications', () => ({}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0 }))
vi.mock('expo-file-system', () => ({}))
vi.mock('../../activity/MobileActivityRow', () => ({
  ACTIVITY_ROW_TEXT_INSET: 0,
  MobileActivityRow: (props: { entry: ActivityEntry }) => {
    renderedEntries.push(props.entry)
    return null
  }
}))
vi.mock('../../activity/MobileActivityUnreadToggle', () => ({
  ACTIVITY_UNREAD_TOGGLE_HEIGHT: 0,
  MobileActivityUnreadToggle: () => null
}))
vi.mock('../../activity/use-activity-projects', () => ({
  useActivityProjects: () => () => null
}))
vi.mock('../../bots/chats/use-open-bot-home', () => ({
  botPlaceClient: (client: unknown) => client,
  useOpenBotHome: () => () => {}
}))
vi.mock('../../components/feedback/TransientToast', () => ({
  TransientToast: () => null,
  useTransientToast: () => ({ message: null, showToast: () => {} })
}))
vi.mock('../../components/feedback/MobileStateView', () => ({
  MobileStateView: (props: { loading?: boolean }) => {
    if (props.loading) {
      loadingShown = true
    }
    return null
  }
}))
vi.mock('../../components/nav-bar/NavBarButton', () => ({ NavBarButton: () => null }))
vi.mock('../../components/nav-bar/PullDownMenu', () => ({ PullDownMenu: () => null }))
vi.mock('../../host-descriptors/use-host-display', () => ({
  useHostDisplay: () => ({ title: 'Computer' })
}))
vi.mock('../../i18n/use-mobile-translation', () => {
  const t = (_key: string, fallback?: string) => fallback ?? ''
  return { useMobileTranslation: () => t }
})
vi.mock('../../layout/responsive-layout', () => ({
  useResponsiveLayout: () => ({ isWideLayout: false, contentMaxWidth: 600 })
}))
vi.mock('./MobileHomeTabEmpty', () => ({ MobileHomeTabEmpty: () => null }))
vi.mock('./MobileHomeTabComputer', () => ({
  useHomeTabComputer: () => ({ computer: null, picker: null })
}))
vi.mock('./MobileHomeTabHeader', () => ({
  MobileHomeTabHeader: () => null,
  useMobileHomeTabTitle: () => ({ scrollProps: {} })
}))

import { MobileHomeActivityTab } from './MobileHomeActivityTab'

const NOW = Date.UTC(2026, 3, 1, 12, 0, 0)
const noop = () => {}
const agentHandlers: AgentListRowHandlers = {
  onOpen: noop,
  onLongPress: noop,
  onSetRead: noop,
  onClear: noop
}

function makePhoneBot(id: string): PhoneBot {
  return {
    id,
    name: `Bot ${id}`,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    avatar: null,
    paused: false,
    agent: 'claude',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  }
}

function makeBotRow(hostId: string, botId: string): HomeBotRow {
  return {
    kind: 'bot',
    key: `${hostId}\nbot:${botId}`,
    placeKey: hostId,
    computerKey: hostId,
    pairedHostId: hostId,
    executionHost: LOCAL_EXECUTION_HOST_ID,
    hostLabel: hostId,
    title: `Bot ${botId}`,
    bot: makePhoneBot(botId),
    dot: 'active',
    line: null,
    asking: true,
    itemsNeedingYou: 1,
    accessRequests: [],
    preview: '1 item',
    age: '1m',
    unread: false,
    needsYou: 1,
    activityAt: NOW
  }
}

function makeQuestionItem(botId: string, uid: string, questionText: string): BotItem {
  return {
    uid,
    number: 1,
    owner: { botId, name: `Bot ${botId}` },
    title: `Item for ${botId}`,
    description: null,
    doneMeans: null,
    status: 'needs_you',
    chat: { id: `chat-${botId}`, kind: 'home', title: null },
    madeBy: null,
    question: { eventId: `e-${uid}`, text: questionText },
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: `e-${uid}`,
    othersLastEventId: `e-${uid}`,
    snoozedUntil: null,
    lastActivityAt: NOW,
    createdAt: NOW - 60_000,
    updatedAt: NOW,
    closedAt: null
  }
}

function makeHomeData(
  rows: readonly HomeBotRow[],
  clients: readonly { hostId: string; client: FakeRpcClient }[]
): MobileHomeData {
  const hosts = clients.map(({ hostId }) => ({ id: hostId, name: hostId }))
  const hostStates = Object.fromEntries(clients.map(({ hostId }) => [hostId, 'connected' as const]))
  const worktreeInfo = Object.fromEntries(
    clients.map(({ hostId }) => [hostId, { rows: [], agents: [], workspaceLineage: {} }])
  )
  const data = {
    sortedHosts: hosts,
    allClients: clients,
    hostStates,
    hostCatalogLoaded: true,
    unreachableHosts: new Set<string>(),
    worktreeInfo,
    bots: { rows, firstListed: true },
    agentList: {
      hosts,
      hostStates,
      worktreeInfo,
      now: NOW,
      pendingActivity: new Map()
    },
    refreshAgents: async () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MobileHomeActivityTab reads only these fields of MobileHomeData.
  return data as unknown as MobileHomeData
}

function questionTexts(): string[] {
  return renderedEntries.flatMap((entry) =>
    entry.kind === 'item' ? [entry.item.question?.text ?? ''] : []
  )
}

async function flushTimers(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }
}

describe('MobileHomeActivityTab bot item revalidation (STA-32777)', () => {
  afterEach(() => {
    renderedEntries.length = 0
    loadingShown = false
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('revalidates a replaced same-count bot question on reopen within 60 s without flashing loading, scoped to pickedHost', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
    vi.setSystemTime(NOW)

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const client1 = createFakeRpcClient()
    const client2 = createFakeRpcClient()
    const clients = [
      { hostId: 'host-1', client: client1 },
      { hostId: 'host-2', client: client2 }
    ]
    const rows = [makeBotRow('host-1', 'bot-1'), makeBotRow('host-2', 'bot-2')]
    const homeData = makeHomeData(rows, clients)

    let view: ReactTestRenderer | null = null
    const renderTab = (active: boolean, pickedHost: string | null) => {
      const tree = createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(MobileHomeActivityTab, {
          data: homeData,
          agentHandlers,
          active,
          pickedHost,
          onPickHost: noop
        })
      )
      act(() => {
        if (view) {
          view.update(tree)
        } else {
          view = create(tree)
        }
      })
    }

    try {
      // Initial open on All computers loads Q1 for both hosts.
      renderTab(true, null)
      await flushTimers()
      client1.requests.at(-1)?.resolve(
        rpcSuccess('rpc-1', {
          items: [makeQuestionItem('bot-1', 'u1', 'Old question host 1')],
          counts: {},
          seenEventId: 'e1'
        })
      )
      client2.requests.at(-1)?.resolve(
        rpcSuccess('rpc-2', {
          items: [makeQuestionItem('bot-2', 'u2', 'Old question host 2')],
          counts: {},
          seenEventId: 'e1'
        })
      )
      await flushTimers()
      expect(questionTexts()).toEqual(['Old question host 1', 'Old question host 2'])

      // Leave Activity; 10 s later (inside the 60 s cache window), both bots replace their question
      // while itemsNeedingYou stays 1 and no botsChanged event reaches the phone.
      renderTab(false, 'host-2')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
      const host1BeforeReopen = client1.requests.at(-1)
      const host2BeforeReopen = client2.requests.at(-1)

      // Reopen Activity filtered to host-2: cached Q1 stays visible with no loading flash while
      // only host-2 revalidates in the background.
      loadingShown = false
      renderTab(true, 'host-2')
      await flushTimers()
      expect(loadingShown).toBe(false)
      expect(questionTexts()).toEqual(['Old question host 2'])

      const host2Revalidation = client2.requests.at(-1)
      if (host2Revalidation && host2Revalidation !== host2BeforeReopen) {
        host2Revalidation.resolve(
          rpcSuccess('rpc-3', {
            items: [makeQuestionItem('bot-2', 'u2-new', 'New question host 2')],
            counts: {},
            seenEventId: 'e2'
          })
        )
      }
      // If unselected host-1 had also revalidated, resolving it would overwrite cached Q1.
      const host1AfterReopen = client1.requests.at(-1)
      if (host1AfterReopen && host1AfterReopen !== host1BeforeReopen) {
        host1AfterReopen.resolve(
          rpcSuccess('rpc-4', {
            items: [makeQuestionItem('bot-1', 'u1-new', 'New question host 1')],
            counts: {},
            seenEventId: 'e2'
          })
        )
      }
      await flushTimers()

      expect(loadingShown).toBe(false)
      expect(questionTexts()).toEqual(['New question host 2'])
      const host1Key = hostQueryKey(
        'host-1',
        activityBotItemsQuery.family,
        { exec: LOCAL_EXECUTION_HOST_ID },
        { botId: 'bot-1', count: 1 }
      )
      expect(queryClient.getQueryData<readonly BotItem[]>(host1Key)?.[0]?.question?.text).toBe(
        'Old question host 1'
      )
    } finally {
      if (view) {
        act(() => {
          view?.unmount()
        })
      }
      queryClient.clear()
    }
  })
})
