// Perf contract for the Agents tab's load order (#57198): the tab used to mount every row it
// held, 3,070 at owner scale, and re-render each one on the 30 s clock. Reverting the tab to mapping every
// row fails the 35 and 60 counts; handing rows `now` again fails the tick count.
// A spoken age frozen at mount fails the label check.
import { createElement, type ReactElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type * as RowText from './agent-list-row-text'
import { agentListPreview } from './agent-list-row-text'
import { AgentSpinnerActiveContext } from './presentation/agent-spinner-visibility'
import type { AgentListRowHandlers } from './MobileAgentListRows'
import { largeAgentListInput, LARGE_LIST_NOW } from './test-support/large-agent-list-fixture'
import type { MobileHomeData } from '../home/use-mobile-home-data'
import { MobileHomeAgentsTab } from '../home/tabs/MobileHomeAgentsTab'

vi.mock('../home/workspaces/MobileHomeWorkspaces', () => ({ MobileHomeWorkspaces: () => null }))
vi.mock('../home/workspaces/use-home-workspace-sheets', () => ({
  useHomeWorkspaceSheets: () => ({ sheets: null })
}))
vi.mock('../components/controls/MobileSegmentedControl', () => ({
  MobileSegmentedControl: () => null
}))

vi.mock('react-native', async () => {
  // Hoisted above the file's imports, so the factory loads React itself.
  const { createElement, Fragment } = await import('react')
  type Section = { key: string; data: readonly unknown[] }
  // Renders every item it is handed, so the count measures what the tab hands over, not windowing.
  const SectionList = (props: {
    sections: readonly Section[]
    keyExtractor: (item: unknown, index: number) => string
    renderItem: (info: { item: unknown; index: number; section: Section }) => ReactNode
    renderSectionHeader: (info: { section: Section }) => ReactNode
    renderSectionFooter: (info: { section: Section }) => ReactNode
    ListHeaderComponent?: ReactElement
    ListEmptyComponent?: ReactElement | null
    ListFooterComponent?: ReactElement | null
  }) =>
    createElement(
      'SectionList',
      null,
      props.ListHeaderComponent,
      props.sections.length === 0 ? props.ListEmptyComponent : null,
      props.sections.map((section) =>
        createElement(
          Fragment,
          { key: section.key },
          props.renderSectionHeader({ section }),
          section.data.map((item, index) =>
            createElement(
              Fragment,
              { key: props.keyExtractor(item, index) },
              props.renderItem({ item, index, section })
            )
          ),
          props.renderSectionFooter({ section })
        )
      ),
      props.ListFooterComponent
    )
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(false),
      addEventListener: () => ({ remove: () => {} })
    },
    Alert: { alert: () => {} },
    Animated: { SectionList },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Easing: { linear: (v: number) => v, bezier: () => (v: number) => v },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
    Pressable: ({ children, ...props }: { children?: unknown }) =>
      createElement(
        'PressableHost',
        props,
        typeof children === 'function' ? children({ pressed: false }) : children
      ),
    RefreshControl: 'RefreshControl',
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: 'Text',
    View: 'View'
  }
})

vi.mock('lucide-react-native', () => ({
  AlarmClock: 'AlarmClock',
  AlarmClockOff: 'AlarmClockOff',
  Bell: 'Bell',
  Check: 'Check',
  CheckCheck: 'CheckCheck',
  ChevronDown: 'ChevronDown',
  ChevronRight: 'ChevronRight',
  ChevronUp: 'ChevronUp',
  ChevronsUpDown: 'ChevronsUpDown',
  CircleAlert: 'CircleAlert',
  CircleStop: 'CircleStop',
  Clock: 'Clock',
  Ellipsis: 'Ellipsis',
  Eye: 'Eye',
  EyeOff: 'EyeOff',
  MessageCircleQuestion: 'MessageCircleQuestion',
  SquareTerminal: 'SquareTerminal',
  Trash2: 'Trash2',
  Undo2: 'Undo2',
  WifiOff: 'WifiOff',
  X: 'X'
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: () => Promise.resolve(null), setItem: () => Promise.resolve() }
}))

vi.mock('./agent-list-row-text', async (importOriginal) => {
  const actual = await importOriginal<typeof RowText>()
  return { ...actual, agentListPreview: vi.fn(actual.agentListPreview) }
})

// The tab's chrome and each row's leaf widgets are outside what this contract counts.
vi.mock('../home/tabs/MobileHomeTabHeader', () => ({
  useMobileHomeTabTitle: () => ({ scrollProps: {} }),
  MobileHomeTabHeader: () => null
}))
vi.mock('../home/tabs/MobileHomeTabComputer', () => ({
  useHomeTabComputer: () => ({ computer: null, picker: null })
}))
vi.mock('../home/tabs/MobileHomeAgentsBottomBar', () => ({ MobileHomeAgentsBottomBar: () => null }))
vi.mock('../home/tabs/MobileHomeTabEmpty', () => ({ MobileHomeTabEmpty: () => null }))
vi.mock('../components/feedback/MobileStateView', () => ({ MobileStateView: () => null }))
vi.mock('../components/nav-bar/NavBarButton', () => ({ NavBarButton: () => null }))
vi.mock('../components/nav-bar/PullDownMenu', () => ({ PullDownMenu: () => null }))
vi.mock('../components/list/SwipeRowActions', () => ({
  SwipeRowActions: (props: { children: (guard: (fn: () => void) => () => void) => ReactNode }) =>
    props.children((fn) => fn)
}))
vi.mock('../components/list/SwipeFullActions', () => ({
  SwipeFullActions: (props: { children: (guard: (fn: () => void) => () => void) => ReactNode }) =>
    props.children((fn) => fn)
}))
vi.mock('../components/list/swiped-row', () => ({ closeSwipedRow: () => {} }))
vi.mock('../components/motion/css-transition', () => ({
  MotionView: 'View',
  cssTransition: () => ({})
}))
vi.mock('../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('../components/icons/MobileRepoIcon', () => ({ MobileRepoIcon: () => null }))
vi.mock('../bots/avatars/MobileBotAvatar', () => ({ MobileBotAvatar: () => null }))
vi.mock('./presentation/AgentSpinner', () => ({ AgentSpinner: () => null }))
vi.mock('../home/MobileHomeSectionHeading', () => ({ MobileHomeSectionHeading: () => null }))
// Its project reads keep their own cache timers.
vi.mock('../activity/use-activity-projects', () => {
  const project = { name: 'Project', color: '#737373', icon: { type: 'letters', text: 'PR' } }
  const projectOf = () => project
  return { useActivityProjects: () => projectOf }
})
vi.mock('../host-descriptors/use-host-display', () => ({
  useHostDisplay: () => ({ title: 'Computer' })
}))
vi.mock('../host-catalog/selection/use-connected-host-picker', () => ({
  hostPickerOptions: () => []
}))
vi.mock('../layout/responsive-layout', () => ({
  useResponsiveLayout: () => ({ isWideLayout: false, contentMaxWidth: 0 })
}))

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
})

const handlers: AgentListRowHandlers = {
  onOpen: () => {},
  onLongPress: () => {},
  onSetRead: () => {},
  onClear: () => {},
  thread: {
    onDone: () => {},
    onReopen: () => {},
    onSnooze: () => {},
    onWake: () => {},
    onDelete: () => {}
  }
}

function homeData(now: number): MobileHomeData {
  const agentList = { ...largeAgentListInput(), now }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tab reads only these fields of Home's data.
  return {
    sortedHosts: agentList.hosts.map((host) => ({ id: host.id, name: host.id })),
    hostStates: agentList.hostStates,
    worktreeInfo: agentList.worktreeInfo,
    unreachableHosts: new Set<string>(),
    hostCatalogLoaded: true,
    allClients: [],
    agentList,
    refreshAgents: () => Promise.resolve()
  } as unknown as MobileHomeData
}

const queryClient = new QueryClient()
const tab = (data: MobileHomeData, active = true) =>
  createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(
      AgentSpinnerActiveContext,
      { value: active },
      createElement(MobileHomeAgentsTab, {
        data,
        handlers,
        active,
        segment: 'sessions',
        onSegmentChange: () => {},
        onBarHeightChange: () => {}
      })
    )
  )

function root() {
  if (!renderer) {
    throw new Error('not rendered')
  }
  return renderer.root
}

// The stand-in Pressable's host element; a component's type never prints as this name.
const isPressable = (node: ReactTestInstance) => String(node.type) === 'PressableHost'

// Each agent row is one pressable carrying its long-press action.
const rowNodes = () =>
  root().findAll(
    (node) => isPressable(node) && node.props.accessibilityActions?.[0]?.name === 'longpress'
  )
const spokenLabels = () => rowNodes().map((node) => String(node.props.accessibilityLabel))

it('hands the list 35 rows, 25 more per tap, and redraws no row on clock ticks', () => {
  vi.useFakeTimers()
  vi.setSystemTime(LARGE_LIST_NOW)
  act(() => {
    renderer = create(tab(homeData(LARGE_LIST_NOW)))
  })
  expect(rowNodes().length).toBe(35)
  // Idle unfolded rows must not attach FoldRow onLayout listeners while scrolling (#77479 / STA-32674).
  expect(root().findAll((node) => typeof node.props.onLayout === 'function').length).toBe(0)

  const showMoreRecent = root().find(
    (node) => isPressable(node) && node.props.accessibilityLabel === 'Show 25 more, 2724 remaining'
  )
  act(() => showMoreRecent.props.onPress())
  expect(rowNodes().length).toBe(60)
  expect(root().findAll((node) => typeof node.props.onLayout === 'function').length).toBe(0)

  const rowRenders = vi.mocked(agentListPreview).mock.calls.length
  const spokenBefore = spokenLabels()
  act(() => {
    vi.advanceTimersByTime(60_000)
    renderer?.update(tab(homeData(LARGE_LIST_NOW + 60_000)))
  })
  expect(vi.mocked(agentListPreview).mock.calls.length - rowRenders).toBe(0)
  // Yet the spoken ages move on: each newest row's age reads a minute more.
  expect(spokenLabels()).not.toEqual(spokenBefore)

  // Hidden Home tabs stay mounted but must release the shared age clock.
  expect(vi.getTimerCount()).toBe(1)
  act(() => renderer?.update(tab(homeData(LARGE_LIST_NOW + 60_000), false)))
  expect(vi.getTimerCount()).toBe(0)
  // Leaving Home redraws no row either.
  expect(vi.mocked(agentListPreview).mock.calls.length - rowRenders).toBe(0)
})
