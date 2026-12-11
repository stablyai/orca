import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../../src/shared/automation-event-triggers'
import type { MobileAutomation, MobileAutomationRow } from './automation-reply-schema'
import type { AutomationRunObservation } from './use-automation-runs'
import { AutomationDetail, automationDetailBar } from './AutomationDetail'

vi.mock('react-native', () => {
  const React = require('react')
  const Pressable = ({ children, ...props }: { children?: unknown; [key: string]: unknown }) =>
    React.createElement(
      'Pressable',
      props,
      typeof children === 'function' ? children({ pressed: false }) : children
    )
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(false),
      addEventListener: () => ({ remove: () => {} })
    },
    ActivityIndicator: 'ActivityIndicator',
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Keyboard: { addListener: () => ({ remove: () => {} }) },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
    Pressable,
    ScrollView: 'ScrollView',
    StyleSheet: {
      create: (styles: unknown) => styles,
      hairlineWidth: 1,
      absoluteFill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }
    },
    Text: 'Text',
    TextInput: 'TextInput',
    View: 'View'
  }
})
vi.mock('react-native-gesture-handler', () => ({
  Gesture: { Pan: () => ({}) },
  GestureDetector: ({ children }: { children?: ReactNode }) => children,
  ScrollView: 'ScrollView'
}))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' },
  Easing: { bezier: () => (t: number) => t },
  runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}))
vi.mock('expo-router', () => ({ useFocusEffect: () => {}, useRouter: () => ({}) }))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: () => Promise.resolve(null),
  setItemAsync: () => Promise.resolve(),
  deleteItemAsync: () => Promise.resolve()
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../components/nav-bar/PullDownMenu', () => ({ PullDownMenu: 'PullDownMenu' }))
vi.mock('../components/nav-bar/NavBarButton', () => ({ NavBarButton: 'NavBarButton' }))
vi.mock('../components/sheets/ConfirmModal', () => ({ ConfirmModal: 'ConfirmModal' }))
vi.mock('../components/controls/MobileSwitch', () => ({ MobileSwitch: 'MobileSwitch' }))

const DAILY: MobileAutomation = {
  id: 'auto-a',
  name: 'Alpha',
  prompt: 'Run Alpha',
  agentId: 'claude',
  projectId: 'proj-1',
  workspaceMode: 'new_per_run',
  workspaceId: null,
  enabled: true,
  timezone: 'UTC',
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  dtstart: 1_700_000_000_000,
  nextRunAt: 1_700_000_000_000,
  baseBranch: null,
  reuseSession: false,
  precheck: null,
  missedRunGraceMinutes: 30
}
// A wait keeps a schedule no Orca reaches; its time is `once.by`.
const WAIT: MobileAutomation = {
  ...DAILY,
  ...EVENT_ONLY_SCHEDULE,
  once: { by: Date.now() + 3_600_000 }
}

function automationRow(automation: MobileAutomation, lastRunStatus: string | null = null) {
  const row: MobileAutomationRow = {
    automation,
    item: {
      automationId: automation.id,
      selector: { kind: 'self' },
      usageSummary: { lastRunStatus }
    }
  }
  return row
}

const HISTORY: AutomationRunObservation = {
  runs: [],
  selected: undefined,
  unavailable: false,
  cursor: null,
  loading: false,
  error: null,
  loadMore: () => {},
  reload: () => {},
  scope: undefined
}

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
})

function render(node: ReactNode) {
  act(() => {
    renderer = create(createElement('Root', null, node))
  })
  return renderer!
}

function texts(root: ReactTestRenderer): string[] {
  return root.root
    .findAll((node) => typeof node.type === 'string')
    .flatMap((node) => node.children.filter((child) => typeof child === 'string'))
}

function detail(row: MobileAutomationRow) {
  return render(
    createElement(AutomationDetail, {
      row,
      client: null,
      disabled: false,
      projectName: 'api',
      onToggle: () => {},
      onEdit: () => {},
      recentRuns: { history: HISTORY, connected: true, live: false, onSelect: () => {} }
    })
  )
}

function menuLabels(row: MobileAutomationRow): string[] {
  const actions = { disabled: false, onEdit: () => {}, onRuns: () => {}, onDelete: () => {} }
  const bar = automationDetailBar(
    row,
    () => {},
    actions,
    (_key, fallback) => fallback,
    'en-US'
  )
  const groups: { label: string }[][] = render(bar.trailing).root.findByType('PullDownMenu').props
    .groups
  return groups.flat().map((entry) => entry.label)
}

describe('AutomationDetail', () => {
  it('opens on its recent runs when the last run failed', () => {
    const shown = texts(detail(automationRow(DAILY, 'dispatch_failed')))
    expect(shown.indexOf('Recent runs')).toBeLessThan(shown.indexOf('On'))
    const healthy = texts(detail(automationRow(DAILY, 'completed')))
    expect(healthy.indexOf('Recent runs')).toBeGreaterThan(healthy.indexOf('On'))
  })

  it('says a wait runs once, at its time, and cancels it rather than deleting it', () => {
    const shown = texts(detail(automationRow(WAIT)))
    expect(shown).toContain('Runs')
    expect(shown).not.toContain('Repeats')
    expect(shown.some((text) => text.startsWith('Once · '))).toBe(true)
    expect(menuLabels(automationRow(WAIT))).toContain('Cancel wait')
    expect(menuLabels(automationRow(DAILY))).toContain('Delete')
    expect(menuLabels({ ...automationRow(WAIT, 'completed'), fired: true })).toContain('Delete')
  })
})
