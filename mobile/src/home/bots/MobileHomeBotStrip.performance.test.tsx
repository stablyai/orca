// Perf contract for STA-32672 (introduced by #76593): MobileHomeBotStrip rendered every bot
// eagerly inside a horizontal ScrollView (200 bots = 200 mounted tiles) and re-rendered every tile
// on every 30 s Home clock tick and unrelated row update; useHomeBots also rebuilt every HomeBotRow
// on every 30 s tick even when no row could change. Reverting virtualization, tile stabilization,
// or useHomeBots's time-boundary cache/row reuse fails the mount window, tick render, or rebuild checks.
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as HomeBotRowsModule from './home-bot-rows'

const counts = vi.hoisted(
  (): {
    avatarRenders: number
    workingRingRenders: number
    lastWorkingRingVisibilityKey: string | undefined
    flatListMounts: number
    scrollViewMounts: number
    lastDataLength: number
    lastInitialNumToRender: number | undefined
    lastHorizontal: boolean | undefined
    lastRemoveClippedSubviews: boolean | undefined
    lastHasSeparator: boolean
    lastGetItemLayout:
      | ((
          data: ArrayLike<unknown> | null | undefined,
          index: number
        ) => {
          length: number
          offset: number
          index: number
        })
      | undefined
    homeBotRowsCalls: number
  } => ({
    avatarRenders: 0,
    workingRingRenders: 0,
    lastWorkingRingVisibilityKey: undefined,
    flatListMounts: 0,
    scrollViewMounts: 0,
    lastDataLength: 0,
    lastInitialNumToRender: undefined,
    lastHorizontal: undefined,
    lastRemoveClippedSubviews: undefined,
    lastHasSeparator: false,
    lastGetItemLayout: undefined,
    homeBotRowsCalls: 0
  })
)

const queryHarness = vi.hoisted(
  (): {
    emptyPairings: ReadonlyMap<string, unknown>
    emptyShared: readonly unknown[]
  } => ({
    emptyPairings: new Map(),
    emptyShared: []
  })
)

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { hairlineWidth: 1, create: <T,>(styles: T) => styles },
  View: ({ children, ...props }: { children?: ReactNode }) =>
    createElement('view', props, children),
  Text: ({ children, ...props }: { children?: ReactNode }) =>
    createElement('text', props, children),
  Pressable: ({ children, ...props }: { children?: unknown }) =>
    createElement(
      'pressable',
      props,
      typeof children === 'function' ? children({ pressed: false }) : children
    ),
  ScrollView: ({ children, ...props }: { children?: ReactNode }) => {
    counts.scrollViewMounts += 1
    return createElement('scroll-view', props, children)
  },
  FlatList: <T,>({
    data,
    renderItem,
    keyExtractor,
    initialNumToRender,
    horizontal,
    removeClippedSubviews,
    ItemSeparatorComponent,
    getItemLayout
  }: {
    data: readonly T[]
    renderItem: (info: { item: T; index: number }) => ReactNode
    keyExtractor?: (item: T, index: number) => string
    initialNumToRender?: number
    horizontal?: boolean
    removeClippedSubviews?: boolean
    ItemSeparatorComponent?: unknown
    getItemLayout?: (
      listData: ArrayLike<unknown> | null | undefined,
      index: number
    ) => { length: number; offset: number; index: number }
  }) => {
    counts.flatListMounts += 1
    counts.lastDataLength = data.length
    counts.lastInitialNumToRender = initialNumToRender
    counts.lastHorizontal = horizontal
    counts.lastRemoveClippedSubviews = removeClippedSubviews
    counts.lastHasSeparator = ItemSeparatorComponent !== undefined
    counts.lastGetItemLayout = getItemLayout
    const limit = initialNumToRender ?? data.length
    return createElement(
      'flat-list',
      null,
      data
        .slice(0, limit)
        .map((item, index) =>
          createElement(
            'flat-list-cell',
            { key: keyExtractor ? keyExtractor(item, index) : String(index) },
            renderItem({ item, index })
          )
        )
    )
  }
}))

vi.mock('../../host-descriptors/direct-pairing-installations', () => ({
  useDirectPairingInstallations: () => queryHarness.emptyPairings
}))

vi.mock('../../query/host-status-query', () => ({
  hostConnectionEpoch: () => 'epoch-1'
}))

const keptRecords = vi.hoisted(() => new Map([['mac-1', { hydration: 'done', kept: undefined }]]))

vi.mock('./kept-home-computers', () => ({
  foldKeptHomeComputer: () => {},
  hydrateKeptHomeComputers: () => {},
  keptHomeComputers: () => keptRecords,
  subscribeKeptHomeComputers: () => () => {}
}))

vi.mock('./use-home-shared-agent-rows', () => ({
  useHomeSharedAgentRows: () => queryHarness.emptyShared
}))

vi.mock('./home-bot-rows', async (importOriginal) => {
  const actual = await importOriginal<typeof HomeBotRowsModule>()
  return {
    ...actual,
    homeBotRows: (input: Parameters<typeof actual.homeBotRows>[0]) => {
      counts.homeBotRowsCalls += 1
      return actual.homeBotRows(input)
    }
  }
})

vi.mock('lucide-react-native', () => ({
  Gauge: () => null,
  Moon: () => null
}))

vi.mock('../../agents/presentation/AgentStateDot', () => ({
  WorkingRing: ({ visibilityKey }: { visibilityKey?: string }) => {
    counts.workingRingRenders += 1
    counts.lastWorkingRingVisibilityKey = visibilityKey
    return createElement('working-ring', { visibilityKey })
  }
}))

vi.mock('../../bots/avatars/MobileBotAvatar', () => ({
  MobileBotAvatar: () => {
    counts.avatarRenders += 1
    return createElement('bot-avatar', null)
  }
}))

vi.mock('../../bots/avatars/MobileBotFaceStack', () => ({
  MobileBotFaceStack: () => {
    counts.avatarRenders += 1
    return createElement('bot-face-stack', null)
  }
}))

const stableTranslate = vi.hoisted(
  () => (_key: string, fallback?: string, values?: { count?: number }) =>
    values?.count === undefined ? (fallback ?? _key) : `${_key}:${values.count}`
)

vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => stableTranslate
}))

vi.mock('../../theme/themed-styles', () => ({
  themedStyleSheet: <T,>(factory: (colors: Record<string, string>) => T) =>
    factory({
      textSecondary: '#666',
      textPrimary: '#111',
      textMuted: '#888',
      translucentFill: '#eee',
      agentQuestion: '#f97316',
      agentDone: '#10b981',
      onAccent: '#fff',
      groupedPage: '#0a0a0a',
      statusAmber: '#eab308'
    }),
  useThemedStyles: <T,>(styles: T) => styles
}))

vi.mock('../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => ({
    textSecondary: '#666',
    textPrimary: '#111',
    textMuted: '#888',
    translucentFill: '#eee',
    agentQuestion: '#f97316',
    agentDone: '#10b981',
    onAccent: '#fff',
    groupedPage: '#0a0a0a',
    statusAmber: '#eab308'
  })
}))

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import type { BotGroup } from '../../../../src/shared/bots/bot-group'
import type { BotListWaits } from '../../../../src/shared/bots/automations/bot-list-waits'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/sidebar/bot-sidebar-view'
import type { ConnectorAccessRequest } from '../../../../src/shared/connector-bot-access-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { botHomeWorktreeId, hostBotsKey } from '../../bots/core/host-bots-read'
import { phoneBotSchema, type PhoneBot } from '../../bots/core/host-bots-operations'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../../host-screen/catalog/host-list-queries'
import type { Translate } from '../../i18n/mobile-i18n'
import { hostObserverOptions } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { HomeAgentEntry, HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import { homeBotOwnWorkQuery } from './home-bot-own-work-query'
import { homeBotRows, type HomeBotRow } from './home-bot-rows'
import { homeBotsQuery, type HomeComputerBots } from './home-bots-query'
import { MobileHomeBotStrip } from './MobileHomeBotStrip'
import { useHomeBots } from './use-home-bots'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only invoke t(key, fallback, values).
const t = stableTranslate as Translate
const BASE_NOW = Date.UTC(2026, 3, 1, 12, 0, 0)
const HOUR_MS = 60 * 60 * 1000

function makeBot(index: number): PhoneBot {
  const id = `bot-${String(index).padStart(3, '0')}`
  return phoneBotSchema.parse({
    id,
    name: `Bot ${String(index).padStart(3, '0')}`,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    chatSessionId: `chat-${id}`,
    agent: 'claude',
    paused: false,
    avatar: null,
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: null,
    google: false
  })
}

function makeAgent(
  bot: PhoneBot,
  at: number,
  state: RuntimeWorktreeAgentRow['state'] = 'done',
  extra: Partial<RuntimeWorktreeAgentRow> = {}
): HomeAgentEntry {
  const worktreeId = botHomeWorktreeId(bot)
  const agent: RuntimeWorktreeAgentRow = {
    paneKey: chatPaneKey(bot.chatSessionId!),
    parentPaneKey: null,
    state,
    agentType: 'claude',
    prompt: 'check',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: state === 'done' ? 'All clear' : null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: at,
    updatedAt: at,
    ...extra
  }
  return {
    worktreeId,
    workspaceName: bot.name,
    repo: 'bots',
    branch: '',
    agent
  }
}

function makeRead(
  bots: readonly PhoneBot[],
  options: {
    accessRequests?: readonly ConnectorAccessRequest[]
    waits?: BotListWaits
    groups?: readonly BotGroup[]
  } = {}
): HomeComputerBots {
  const hostKey = hostBotsKey('mac-1', LOCAL_EXECUTION_HOST_ID)
  return {
    answers: [
      {
        key: hostKey,
        pairedHostId: 'mac-1',
        executionHost: LOCAL_EXECUTION_HOST_ID,
        answer: {
          kind: 'bots',
          bots: [...bots],
          hideBotCreated: false,
          view: DEFAULT_BOT_SIDEBAR_VIEW,
          enabled: true,
          takesCreate: true,
          takesTemplates: true,
          waits: options.waits ?? {},
          needsYou: {}
        }
      }
    ],
    groupsByKey: options.groups ? { [hostKey]: [...options.groups] } : {},
    accessRequests:
      options.accessRequests && options.accessRequests.length > 0
        ? { [hostKey]: [...options.accessRequests] }
        : {},
    epoch: 'epoch-1',
    readAt: BASE_NOW
  }
}

function buildRows(
  bots: readonly PhoneBot[],
  agents: readonly HomeAgentEntry[],
  now: number,
  options: {
    accessRequests?: readonly ConnectorAccessRequest[]
    waits?: BotListWaits
    groups?: readonly BotGroup[]
  } = {}
) {
  return homeBotRows({
    hosts: [{ id: 'mac-1', name: 'My Mac' }],
    hostStates: { 'mac-1': 'connected' },
    unreachableHosts: new Set(),
    botsByHost: { 'mac-1': makeRead(bots, options) },
    freshHosts: new Set(['mac-1']),
    kept: {},
    hydrated: new Set(['mac-1']),
    worktreeInfo: {
      'mac-1': {
        hostId: 'mac-1',
        totalWorktrees: bots.length,
        activeCount: 0,
        agents: [...agents]
      }
    },
    now,
    t
  })
}

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  if (renderer) {
    act(() => renderer?.unmount())
    renderer = undefined
  }
  counts.avatarRenders = 0
  counts.workingRingRenders = 0
  counts.lastWorkingRingVisibilityKey = undefined
  counts.flatListMounts = 0
  counts.scrollViewMounts = 0
  counts.lastDataLength = 0
  counts.lastInitialNumToRender = undefined
  counts.lastHorizontal = undefined
  counts.lastRemoveClippedSubviews = undefined
  counts.lastHasSeparator = false
  counts.lastGetItemLayout = undefined
  counts.homeBotRowsCalls = 0
})

describe('MobileHomeBotStrip virtualization and 30 s clock perf contract', () => {
  it('mounts a bounded horizontal FlatList window for 200 bots and re-renders 0 tiles on 30 s ticks', () => {
    const bots = Array.from({ length: 200 }, (_, index) => makeBot(index))
    // Bot 0 finished just now (age rolls every minute); others finished hours ago.
    const agents = bots.map((bot, index) =>
      makeAgent(bot, index === 0 ? BASE_NOW : BASE_NOW - (index + 2) * HOUR_MS)
    )
    const group: BotGroup = {
      id: 'room-1',
      name: 'Ops Room',
      hostId: 'local',
      revision: 1,
      folder: 'ops-room',
      folderWorkspaceId: 'fw-room-1',
      createdAt: BASE_NOW - HOUR_MS,
      members: [
        { botId: bots[0]!.id, sessionId: 'sess-0' },
        { botId: bots[1]!.id, sessionId: 'sess-1' }
      ],
      formerSessionIds: [],
      replyMode: { kind: 'all' },
      latest: { authorName: 'Bot 000', text: 'Ready', at: BASE_NOW - 30_000 }
    }
    const opened: HomeBotRow[] = []
    const onOpen = (row: HomeBotRow) => opened.push(row)

    const initial = buildRows(bots, agents, BASE_NOW, { groups: [group] })
    act(() => {
      renderer = create(
        createElement(MobileHomeBotStrip, {
          rows: initial.rows,
          placeholders: 0,
          placeholdersHidden: true,
          askingBotIds: new Set<string>(),
          onOpen
        })
      )
    })

    expect(counts.flatListMounts).toBe(1)
    expect(counts.scrollViewMounts).toBe(0)
    expect(counts.lastHorizontal).toBe(true)
    expect(counts.lastRemoveClippedSubviews).toBe(false)
    expect(counts.lastHasSeparator).toBe(true)
    expect(counts.lastDataLength).toBe(201)
    expect(counts.lastInitialNumToRender).toBe(10)
    expect(counts.avatarRenders).toBe(10)
    expect(counts.lastGetItemLayout?.(initial.rows, 0)).toEqual({
      length: 80,
      offset: 16,
      index: 0
    })
    expect(counts.lastGetItemLayout?.(initial.rows, 200)).toEqual({
      length: 68,
      offset: 16 + 200 * 80,
      index: 200
    })

    const rendersAfterMount = counts.avatarRenders

    // Simulate 30 s and 60 s Home clock ticks (fresh rows from homeBotRows + fresh askingBotIds Set).
    const tick30 = buildRows(bots, agents, BASE_NOW + 30_000, { groups: [group] })
    act(() => {
      renderer!.update(
        createElement(MobileHomeBotStrip, {
          rows: tick30.rows,
          placeholders: 0,
          placeholdersHidden: true,
          askingBotIds: new Set<string>(),
          onOpen
        })
      )
    })
    expect(counts.avatarRenders - rendersAfterMount).toBe(0)

    const tick60 = buildRows(bots, agents, BASE_NOW + 60_000, { groups: [group] })
    act(() => {
      renderer!.update(
        createElement(MobileHomeBotStrip, {
          rows: tick60.rows,
          placeholders: 0,
          placeholdersHidden: true,
          askingBotIds: new Set<string>(),
          onOpen
        })
      )
    })
    expect(counts.avatarRenders - rendersAfterMount).toBe(0)

    // Tapping a tile after the 60 s tick still delivers the latest HomeBotRow.
    const firstPressable = renderer!.root.findAll(
      (node: ReactTestInstance) => String(node.type) === 'pressable'
    )[0]!
    act(() => {
      firstPressable.props.onPress()
    })
    expect(opened).toHaveLength(1)
    expect(opened[0]).toBe(tick60.rows[0])

    // Flipping 1 visible bot to asking re-renders only that 1 tile.
    const firstBotId = tick60.rows[0]!.kind === 'bot' ? tick60.rows[0]!.bot.id : ''
    act(() => {
      renderer!.update(
        createElement(MobileHomeBotStrip, {
          rows: tick60.rows,
          placeholders: 0,
          placeholdersHidden: true,
          askingBotIds: new Set([firstBotId]),
          onOpen
        })
      )
    })
    expect(counts.avatarRenders - rendersAfterMount).toBe(1)

    // Flipping 1 visible bot to working renders its WorkingRing wired to the tile's visibilityKey.
    const workingAgents = agents.map((entry, index) =>
      index === 0 ? makeAgent(bots[0]!, BASE_NOW + 60_000, 'working') : entry
    )
    const workingRows = buildRows(bots, workingAgents, BASE_NOW + 60_000, { groups: [group] })
    act(() => {
      renderer!.update(
        createElement(MobileHomeBotStrip, {
          rows: workingRows.rows,
          placeholders: 0,
          placeholdersHidden: true,
          askingBotIds: new Set<string>(),
          onOpen
        })
      )
    })
    expect(counts.avatarRenders - rendersAfterMount).toBe(2)
    expect(counts.workingRingRenders).toBe(1)
    expect(counts.lastWorkingRingVisibilityKey).toBe(workingRows.rows[0]!.key)

    // Empty strip renders null; placeholder-only strip renders bounded placeholder tiles.
    act(() => {
      renderer!.update(
        createElement(MobileHomeBotStrip, {
          rows: [],
          placeholders: 0,
          placeholdersHidden: true,
          askingBotIds: new Set<string>(),
          onOpen
        })
      )
    })
    expect(renderer!.toJSON()).toBeNull()

    act(() => {
      renderer!.update(
        createElement(MobileHomeBotStrip, {
          rows: [],
          placeholders: 4,
          placeholdersHidden: false,
          askingBotIds: new Set<string>(),
          onOpen
        })
      )
    })
    expect(counts.lastDataLength).toBe(4)
  })

  it('skips homeBotRows in useHomeBots across 30 s ticks until a time boundary and reuses unchanged rows', () => {
    const bots = Array.from({ length: 200 }, (_, index) => makeBot(index))
    // Bot 0 finished at BASE_NOW (age changes at +60 s); 199 bots finished hours ago.
    const agents = bots.map((bot, index) =>
      makeAgent(bot, index === 0 ? BASE_NOW : BASE_NOW - (index + 2) * HOUR_MS)
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only identity is read by mocked hostConnectionEpoch.
    const client = {} as RpcClient
    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity, retry: false } }
    })
    queryClient.setQueryData(
      hostObserverOptions(homeBotsQuery, client, 'mac-1', HOST_LIST_TARGET, NO_HOST_LIST_INPUT)
        .queryKey,
      makeRead(bots)
    )
    queryClient.setQueryData(
      hostObserverOptions(
        homeBotOwnWorkQuery,
        client,
        'mac-1',
        HOST_LIST_TARGET,
        NO_HOST_LIST_INPUT
      ).queryKey,
      null
    )

    const homeHosts = [{ hostId: 'mac-1', client }]
    const hosts = [{ id: 'mac-1', name: 'My Mac' }]
    const hostStates = { 'mac-1': 'connected' as const }
    const unreachableHosts = new Set<string>()
    const worktreeInfo: Record<string, HostWorktreeInfo> = {
      'mac-1': {
        hostId: 'mac-1',
        totalWorktrees: bots.length,
        activeCount: 0,
        agents
      }
    }

    let latest: ReturnType<typeof useHomeBots> | null = null
    function Host(props: { now: number }) {
      latest = useHomeBots({
        homeHosts,
        hosts,
        hostStates,
        unreachableHosts,
        worktreeInfo,
        now: props.now,
        subscribed: true
      })
      return null
    }
    const renderHost = (now: number) =>
      createElement(QueryClientProvider, { client: queryClient }, createElement(Host, { now }))

    act(() => {
      renderer = create(renderHost(BASE_NOW))
    })
    expect(counts.homeBotRowsCalls).toBe(1)
    const initialRows = latest!.rows
    expect(initialRows).toHaveLength(200)

    // +30 s tick: before bot 0's +60 s boundary -> 0 homeBotRows recomputations and identical rows array.
    act(() => {
      renderer!.update(renderHost(BASE_NOW + 30_000))
    })
    expect(counts.homeBotRowsCalls).toBe(1)
    expect(latest!.rows).toBe(initialRows)

    // +60 s tick: bot 0 crosses minute boundary -> 1 recomputation, 199 unchanged rows keep object identity.
    act(() => {
      renderer!.update(renderHost(BASE_NOW + 60_000))
    })
    expect(counts.homeBotRowsCalls).toBe(2)
    expect(latest!.rows).not.toBe(initialRows)
    expect(latest!.rows[0]).not.toBe(initialRows[0])
    expect(latest!.rows[0]!.age).not.toBe(initialRows[0]!.age)
    let reused = 0
    for (let i = 1; i < latest!.rows.length; i += 1) {
      if (latest!.rows[i] === initialRows[i]) {
        reused += 1
      }
    }
    expect(reused).toBe(199)

    // Backward clock skew recomputes instead of serving stale future rows.
    act(() => {
      renderer!.update(renderHost(BASE_NOW))
    })
    expect(counts.homeBotRowsCalls).toBe(3)
    expect(latest!.rows[0]!.age).toBe(initialRows[0]!.age)
    queryClient.clear()
  })

  it('computes exact nextTimeChangeAt without defeating the 30 s cache for timed waits or decayed live-PTY rows', () => {
    const bot = makeBot(0)

    // Working agent decays at observedAt + 30 min + 1 ms (1,800,001 ms).
    const workingAt = buildRows([bot], [makeAgent(bot, BASE_NOW, 'working')], BASE_NOW + 10_000)
    expect(workingAt.nextTimeChangeAt).toBe(BASE_NOW + 1_800_001)

    // Already-decayed live-PTY row never changes again from time passing.
    const decayedPty = buildRows(
      [bot],
      [makeAgent(bot, BASE_NOW - 2 * HOUR_MS, 'working', { hasLivePty: true })],
      BASE_NOW
    )
    expect(decayedPty.nextTimeChangeAt).toBe(Infinity)

    // Timed wait with deadline 2 hours ahead does not invalidate on every 30 s tick.
    const waitDeadline = BASE_NOW + 2 * HOUR_MS
    const singleWait = buildRows([bot], [], BASE_NOW, {
      waits: { [bot.id]: [{ label: 'deploy', by: waitDeadline }] }
    })
    expect(singleWait.nextTimeChangeAt).toBeGreaterThan(BASE_NOW + 30_000)
    expect(singleWait.nextTimeChangeAt).toBeLessThanOrEqual(waitDeadline)

    // Multi-wait shows count only, so its earliest change is the soonest deadline itself.
    const multiWait = buildRows([bot], [], BASE_NOW, {
      waits: {
        [bot.id]: [
          { label: 'deploy', by: waitDeadline },
          { label: 'review', by: waitDeadline + HOUR_MS }
        ]
      }
    })
    expect(multiWait.nextTimeChangeAt).toBe(waitDeadline)

    // Expiring access request clamps nextTimeChangeAt to its exact expiry.
    const accessExpiry = BASE_NOW + 45_000
    const accessAt = buildRows([bot], [makeAgent(bot, BASE_NOW - 2 * HOUR_MS)], BASE_NOW, {
      accessRequests: [
        {
          requestId: 'req-1',
          botId: bot.id,
          source: 'slack',
          workspaceId: 'T1',
          workspaceName: 'Acme',
          requester: { id: 'U1', name: 'Alex', handle: '@alex', detail: '#general' },
          createdAt: BASE_NOW - 1000,
          expiresAt: accessExpiry
        }
      ]
    })
    expect(accessAt.nextTimeChangeAt).toBe(accessExpiry)
  })
})
