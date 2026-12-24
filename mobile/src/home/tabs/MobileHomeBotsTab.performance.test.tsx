// Perf contract for STA-32671 (introduced by #77479): once opened, a hidden Bots tab kept
// rebuilding ask lines and re-arranging rows/folders on every refresh and 30 s clock tick.
// Reverting the hidden-tab gating in MobileHomeBotsTab fails the hidden refresh counts.
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { BotItem } from '../../../../src/shared/bots/bot-items'
import type * as BotFolderMirror from '../../../../src/shared/bots/bot-folder-mirror'
import type * as FeedAskRows from '../feed-ask-rows'
import type * as HomeBotFolders from '../bots/home-bot-folders'
import type { HomeBotRow } from '../bots/home-bot-rows'
import type { HomeBotAskLine } from '../bots/MobileHomeBotListRow'
import type * as MobileHomeBotFaceModule from '../bots/MobileHomeBotFace'
import type * as MobileHomeBotsBottomBarModule from './MobileHomeBotsBottomBar'
import type { FeedAsk } from '../use-feed-asks'
import type { MobileHomeData } from '../use-mobile-home-data'

const { arrangeByFoldersSpy, feedAskRowsSpy, homeBotFoldersSpy, botListRowRenderSpy } = vi.hoisted(
  () => ({
    arrangeByFoldersSpy: vi.fn(),
    feedAskRowsSpy: vi.fn(),
    homeBotFoldersSpy: vi.fn(),
    botListRowRenderSpy: vi.fn()
  })
)

vi.mock('../../../../src/shared/bots/bot-folder-mirror', async (importOriginal) => {
  const actual = await importOriginal<typeof BotFolderMirror>()
  arrangeByFoldersSpy.mockImplementation(actual.arrangeByFolders)
  return { ...actual, arrangeByFolders: arrangeByFoldersSpy }
})

vi.mock('../feed-ask-rows', async (importOriginal) => {
  const actual = await importOriginal<typeof FeedAskRows>()
  feedAskRowsSpy.mockImplementation(actual.feedAskRows)
  return { ...actual, feedAskRows: feedAskRowsSpy }
})

vi.mock('../bots/home-bot-folders', async (importOriginal) => {
  const actual = await importOriginal<typeof HomeBotFolders>()
  homeBotFoldersSpy.mockImplementation(actual.homeBotFolders)
  return { ...actual, homeBotFolders: homeBotFoldersSpy }
})

vi.mock('react-native', async () => {
  const { createElement: h } = await import('react')
  const AnimatedScrollView = ({ children, ...props }: { children?: ReactNode }) =>
    h('ScrollView', props, children)
  return {
    Animated: { ScrollView: AnimatedScrollView, Value: class {} },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios ?? o.default },
    Pressable: 'Pressable',
    StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1 },
    Text: 'Text',
    View: 'View'
  }
})

vi.mock('lucide-react-native', () => ({
  ArrowDown: 'ArrowDown',
  ArrowUp: 'ArrowUp',
  Bot: 'Bot',
  Pin: 'Pin',
  PinOff: 'PinOff',
  Plus: 'Plus',
  Users: 'Users'
}))
vi.mock('../../components/sheets/ActionSheetModal', () => ({ ActionSheetModal: () => null }))
vi.mock('../../components/feedback/TransientToast', () => ({
  TransientToast: () => null,
  useTransientToast: () => ({ message: null, action: null })
}))
vi.mock('expo-network', () => ({}))
vi.mock('expo-notifications', () => ({}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0 }))
vi.mock('expo-file-system', () => ({}))
vi.mock('expo-router', () => ({ useRouter: () => ({ push: () => {} }) }))

// Exercise real useOpenFeedAsk; mock only the leaf navigation hook with a stable callback.
vi.mock('../../bots/chats/use-open-bot-home', () => {
  const openBotHome = () => {}
  return { useOpenBotHome: () => openBotHome }
})

vi.mock('../bots/MobileHomeBotListRow', () => ({
  NESTED_INSET: 0,
  MobileHomeBotListRow: (props: { row: HomeBotRow; ask?: HomeBotAskLine }) => {
    botListRowRenderSpy(props.row.key, props.ask?.text)
    return null
  }
}))

vi.mock('../bots/MobileHomeBotFolderRow', () => ({ MobileHomeBotFolderRow: () => null }))
vi.mock('../MobileHomeSectionHeading', () => ({ MobileHomeSectionHeading: () => null }))
vi.mock('../bots/MobileSharedAgentRequestRows', () => ({
  MobileSharedAgentRequestRows: () => null,
  useSharedAgentRequests: () => []
}))
vi.mock('../bots/use-home-new-group', () => ({
  useHomeNewGroup: () => ({ available: false, start: () => {}, sheets: null })
}))
vi.mock('./MobileHomeTabHeader', () => ({
  MobileHomeTabHeader: () => null,
  useMobileHomeTabTitle: () => ({ scrollProps: {} })
}))
vi.mock('../../components/nav-bar/BottomSearchBar', () => ({ BottomSearchBar: () => null }))
vi.mock('./MobileHomeBotsBottomBar', async (importOriginal) => {
  const actual = await importOriginal<typeof MobileHomeBotsBottomBarModule>()
  return { ...actual, MobileHomeBotsBottomBar: () => null }
})
vi.mock('../../components/motion/AutoHeight', () => ({
  Presence: ({ children }: { children?: ReactNode }) => children ?? null
}))
vi.mock('../../components/nav-bar/PullDownMenu', () => ({ PullDownMenu: () => null }))
vi.mock('../../components/nav-bar/NavBarButton', () => ({ NavBarButton: () => null }))
vi.mock('../../components/feedback/MobileStateView', () => ({
  MobileNoMatchState: () => null,
  MobileOfflineState: () => null,
  MobileStateView: () => null
}))
vi.mock('../../bots/MobileBotRowView', () => ({ MobileBotRowView: () => null }))
vi.mock('../../bots/core/use-mobile-bot-usage-limit-stop', () => ({
  useMobileBotUsageLimitStop: () => null
}))
vi.mock('../bots/MobileHomeBotFace', async (importOriginal) => {
  const actual = await importOriginal<typeof MobileHomeBotFaceModule>()
  return { ...actual, MobileHomeBotFace: () => null }
})
vi.mock('../bots/HomeBotsReadFailure', () => ({ HomeBotsReadFailure: () => null }))
vi.mock('../../components/list/ListGroup', () => ({
  ListGroup: () => null,
  SectionHeader: () => null
}))
vi.mock('../../bots/avatars/MobileBotAvatar', () => ({ BOT_HERO_FACE: 44 }))
vi.mock('../../host-update-notice/HostUpdateNotice', () => ({ HostUpdateNotice: () => null }))
vi.mock('../../bots/avatars/MobileBotFaceStack', () => ({ MobileBotFaceStack: () => null }))
vi.mock('../../bots/MobileBotsSectionHeader', () => ({ MobileBotsListEnd: () => null }))
vi.mock('./FeedSkeletonRows', () => ({ FeedSkeletonRows: () => null }))
vi.mock('./MobileHomeTabEmpty', () => ({ MobileHomeTabEmpty: () => null }))
vi.mock('../../layout/responsive-layout', () => ({
  useResponsiveLayout: () => ({ isWideLayout: false, contentMaxWidth: 600 })
}))
vi.mock('../../i18n/use-mobile-translation', () => {
  const t = (_key: string, fallback?: string) => fallback ?? ''
  return { useMobileTranslation: () => t }
})

import { MobileHomeBotsTab } from './MobileHomeBotsTab'

const BASE_NOW = 1_700_000_000_000
const noop = () => {}
const noopReconnect = async () => {}

function makeBotRow(index: number, now: number): Extract<HomeBotRow, { kind: 'bot' }> {
  const id = `bot-${index}`
  return {
    kind: 'bot',
    key: `host-1\nbot:${id}`,
    placeKey: 'host-1',
    computerKey: 'host-1',
    pairedHostId: 'host-1',
    executionHost: LOCAL_EXECUTION_HOST_ID,
    hostLabel: 'MacBook',
    title: `Bot ${index}`,
    preview: 'Idle',
    age: '1m',
    unread: false,
    needsYou: 0,
    activityAt: now - index * 1000,
    bot: {
      id,
      name: `Bot ${index}`,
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
    },
    dot: 'active',
    line: null,
    asking: false
  }
}

function makeBotItem(botId: string, uid: string, title: string, now: number): BotItem {
  return {
    uid,
    number: 1,
    owner: { botId, name: null },
    title,
    description: null,
    doneMeans: null,
    status: 'needs_you',
    chat: { id: `chat-${uid}`, kind: 'home', title: null },
    madeBy: null,
    question: null,
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: 'e1',
    othersLastEventId: 'e1',
    snoozedUntil: null,
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now,
    closedAt: null
  }
}

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  arrangeByFoldersSpy.mockClear()
  feedAskRowsSpy.mockClear()
  homeBotFoldersSpy.mockClear()
  botListRowRenderSpy.mockClear()
})

describe('MobileHomeBotsTab hidden-tab perf contract (STA-32671)', () => {
  it('skips ask-line building, folder arrangement, and row renders while hidden and updates on return', () => {
    const hostCatalog = [{ id: 'host-1', name: 'MacBook' }]

    const buildData = (tick: number): MobileHomeData => {
      const tickNow = BASE_NOW + tick * 30_000
      const rows = Array.from({ length: 20 }, (_, i) => makeBotRow(i, tickNow))
      const asks: FeedAsk[] = rows.slice(0, 5).map((row, i) => ({
        kind: 'item' as const,
        key: `${row.key}\nitem:u-${i}-${tick}`,
        at: tickNow - i * 1000,
        bot: row,
        item: makeBotItem(row.bot.id, `u-${i}-${tick}`, `Item ${i}`, tickNow),
        question: `Need input ${i} tick ${tick}`
      }))
      const askingBotIds = new Set(rows.slice(0, 5).map((row) => row.bot.id))
      const data = {
        allClients: [],
        sortedHosts: [],
        hostStates: { 'host-1': 'connected' as const },
        router: {},
        hostCatalog,
        hostCatalogLoaded: true,
        hostCatalogAuthoritative: true,
        bots: {
          rows,
          folderSource: { routes: [], rows, hostNames: new Map([['host-1', 'MacBook']]) },
          computers: [],
          labels: new Map([['host-1', 'MacBook']]),
          unavailable: [],
          listable: true,
          awaiting: false,
          activityByHost: new Map(),
          firstListed: true
        },
        needsYou: { asks, askingBotIds, loading: false },
        agentList: { now: tickNow }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tab reads only these fields of Home's data.
      return data as unknown as MobileHomeData
    }

    const renderTab = (active: boolean, tick: number) =>
      createElement(MobileHomeBotsTab, {
        data: buildData(tick),
        bottomInset: 0,
        active,
        onBarHeightChange: noop,
        onPairDesktop: noop,
        onReconnect: noopReconnect,
        onOpenFeed: noop,
        onOpenBot: noop
      })

    act(() => {
      renderer = create(renderTab(true, 0))
    })
    act(() => {
      renderer!.update(renderTab(false, 0))
    })

    feedAskRowsSpy.mockClear()
    arrangeByFoldersSpy.mockClear()
    homeBotFoldersSpy.mockClear()
    botListRowRenderSpy.mockClear()

    for (let tick = 1; tick <= 5; tick += 1) {
      act(() => {
        renderer!.update(renderTab(false, tick))
      })
    }

    expect(feedAskRowsSpy).toHaveBeenCalledTimes(0)
    expect(arrangeByFoldersSpy).toHaveBeenCalledTimes(0)
    expect(homeBotFoldersSpy).toHaveBeenCalledTimes(0)
    expect(botListRowRenderSpy).toHaveBeenCalledTimes(0)

    act(() => {
      renderer!.update(renderTab(true, 5))
    })

    expect(feedAskRowsSpy).toHaveBeenCalledTimes(1)
    expect(arrangeByFoldersSpy).toHaveBeenCalledTimes(1)
    expect(homeBotFoldersSpy).toHaveBeenCalledTimes(1)
    expect(botListRowRenderSpy).toHaveBeenCalledTimes(20)
    expect(botListRowRenderSpy.mock.calls[0]).toEqual(['host-1\nbot:bot-0', 'Need input 0 tick 5'])
  })
})
