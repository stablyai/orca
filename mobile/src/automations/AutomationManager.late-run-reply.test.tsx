import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { MobileAutomation, MobileAutomationRun } from './automation-reply-schema'
import { AutomationManager } from './AutomationManager'
import { hostQueryKey } from '../query/host-query-key'

const pendingTimings: ((finished: boolean) => void)[] = []
let deferCloseTimings = false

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
  withTiming: (value: number, _config?: unknown, callback?: (finished: boolean) => void) => {
    if (callback) {
      if (deferCloseTimings) {
        pendingTimings.push(callback)
      } else {
        callback(true)
      }
    }
    return value
  }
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

vi.mock('../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('./AutomationEditorSheet', () => ({ AutomationEditorSheet: () => null }))

function makeAutomation(id: string, name: string): MobileAutomation {
  return {
    id,
    name,
    prompt: `Run ${name}`,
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
}

function makeRun(id: string, automationId: string, title: string): MobileAutomationRun {
  return {
    id,
    automationId,
    title,
    status: 'completed',
    trigger: 'manual',
    scheduledFor: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    startedAt: 1_700_000_001_000,
    dispatchedAt: 1_700_000_001_000,
    workspaceId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    error: null,
    outputSnapshot: {
      content: `Output of ${title}`,
      capturedAt: 1_700_000_002_000,
      truncated: false
    },
    precheckResult: null,
    usage: null
  }
}

const AUTO_A = makeAutomation('auto-a', 'Alpha')
const AUTO_B = makeAutomation('auto-b', 'Beta')
const RUN_A = makeRun('run-a-1', 'auto-a', 'Alpha run 1')
const RUN_A_NEW = makeRun('run-a-new', 'auto-a', 'Alpha manual run')
const RUN_B = makeRun('run-b-1', 'auto-b', 'Beta run 1')

function reply(id: string, result: unknown) {
  return { id, ok: true as const, result, _meta: { runtimeId: 'runtime-1' } }
}

async function flushMicrotasks() {
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('AutomationManager late Run now reply', () => {
  let renderer: ReactTestRenderer | null = null
  let queryClient: QueryClient | null = null

  afterEach(() => {
    deferCloseTimings = false
    pendingTimings.length = 0
    if (renderer) {
      act(() => renderer!.unmount())
      renderer = null
    }
    queryClient?.clear()
    queryClient = null
  })

  async function mountManager(
    focus: {
      startOnAutomation?: string
      startOnRun?: string
      rooted?: { leave: () => void; openRuns: (automationId: string) => void }
      /** An earlier visit's list, read before the automation existed, and a refresh that fails. */
      staleList?: boolean
      /** A list cached on an earlier visit, shown before the screen has its client. */
      cachedBeforeClient?: boolean
    } = {}
  ) {
    const { staleList, cachedBeforeClient, ...props } = focus
    const client = createFakeRpcClient({ getLastConnectedAt: () => 1, getGeneration: () => 1 })
    const runsScopes: (string | undefined)[] = []
    let pendingRunNow: { resolve: (run: MobileAutomationRun) => void } | null = null

    const originalSend = client.sendRequest
    client.sendRequest = (method, params, options) => {
      if (method === 'automation.list') {
        if (staleList) {
          return Promise.reject(new Error('list failed'))
        }
        return Promise.resolve(
          reply('list', {
            automations: [AUTO_A, AUTO_B],
            items: [
              { automationId: 'auto-a', selector: { kind: 'self' }, usageSummary: null },
              { automationId: 'auto-b', selector: { kind: 'self' }, usageSummary: null }
            ]
          })
        )
      }
      if (method === 'status.get') {
        return Promise.resolve(reply('status', { capabilities: [] }))
      }
      if (method === 'automation.runs') {
        const record = typeof params === 'object' && params !== null ? params : {}
        const runId =
          'runId' in record && typeof record.runId === 'string' ? record.runId : undefined
        const automationId =
          'automationId' in record && typeof record.automationId === 'string'
            ? record.automationId
            : undefined
        if (runId) {
          const run = [RUN_A, RUN_A_NEW, RUN_B].find((entry) => entry.id === runId)
          return Promise.resolve(reply('run', { run }))
        }
        runsScopes.push(automationId)
        const runs =
          automationId === 'auto-a' ? [RUN_A] : automationId === 'auto-b' ? [RUN_B] : [RUN_A, RUN_B]
        return Promise.resolve(reply('runs', { runs, nextCursor: null }))
      }
      if (method === 'automation.runNow') {
        return new Promise((resolve) => {
          pendingRunNow = {
            resolve: (run) => resolve(reply('runNow', { run }))
          }
        })
      }
      return originalSend(method, params, options)
    }

    queryClient = new QueryClient({
      defaultOptions: { queries: { networkMode: 'always', retry: false } }
    })
    if (staleList) {
      queryClient.setQueryData(hostQueryKey('host-1', 'automation.list', { exec: 'local' }, {}), {
        rows: [],
        capabilities: [],
        epoch: 'earlier'
      })
    }
    if (cachedBeforeClient) {
      queryClient.setQueryData(hostQueryKey('host-1', 'automation.list', { exec: 'local' }, {}), {
        rows: [
          {
            automation: AUTO_A,
            item: { automationId: 'auto-a', selector: { kind: 'self' }, usageSummary: null }
          }
        ],
        capabilities: [],
        epoch: 'earlier'
      })
    }

    const tree = (withClient: typeof client | null) =>
      createElement(
        QueryClientProvider,
        { client: queryClient! },
        createElement(AutomationManager, {
          client: withClient,
          hostId: 'host-1',
          ...props,
          renderHeader: (tabs, bar) =>
            createElement(
              'Header',
              { testID: 'automation-header', pageTitle: bar.page?.title ?? null },
              bar.page
                ? createElement('Pressable', {
                    testID: `back:${bar.page.title}`,
                    onPress: bar.page.onBack
                  })
                : tabs
            )
        })
      )
    await act(async () => {
      renderer = create(tree(cachedBeforeClient ? null : client))
    })
    if (cachedBeforeClient) {
      await act(async () => {
        renderer!.update(tree(client))
      })
    }
    await act(async () => {
      await flushMicrotasks()
    })

    const pressByLabel = async (label: string) => {
      const target = renderer!.root.findAll(
        (node) =>
          typeof node.props.onPress === 'function' &&
          (node.props.accessibilityLabel === label ||
            node.props.testID === label ||
            (typeof node.props.accessibilityLabel === 'string' &&
              node.props.accessibilityLabel.startsWith(`${label},`)))
      )
      expect(target.length, `expected pressable for "${label}"`).toBeGreaterThan(0)
      await act(async () => {
        target.at(-1)!.props.onPress()
      })
      await act(async () => {
        await flushMicrotasks()
      })
    }

    const pressButtonWithText = async (label: string) => {
      const pressables = renderer!.root.findAll(
        (node) =>
          typeof node.props.onPress === 'function' &&
          node.findAll((child) => child.children.includes(label)).length > 0
      )
      expect(pressables.length, `expected pressable containing "${label}"`).toBeGreaterThan(0)
      await act(async () => {
        pressables.at(-1)!.props.onPress()
      })
      await act(async () => {
        await flushMicrotasks()
      })
    }

    const visiblePageTitles = () =>
      renderer!.root
        .findAll((node) => node.props.testID === 'automation-header')
        .flatMap((node) => (typeof node.props.pageTitle === 'string' ? [node.props.pageTitle] : []))

    const hasText = (text: string) =>
      renderer!.root.findAll((node) => node.children.includes(text)).length > 0

    return {
      hasText,
      runsScopes,
      getPendingRunNow: () => pendingRunNow,
      pressByLabel,
      pressButtonWithText,
      visiblePageTitles
    }
  }

  it('does not strand openedRun or pollute subsequent automation/Runs history when Run now replies after backing out', async () => {
    const harness = await mountManager()

    // Open Alpha and start Run now.
    await harness.pressByLabel('Alpha')
    expect(harness.visiblePageTitles()).toContain('Alpha')
    await harness.pressButtonWithText('Run now')
    expect(harness.getPendingRunNow()).not.toBeNull()

    // Back out to the list before Run now replies.
    await harness.pressByLabel('back:Alpha')
    expect(harness.visiblePageTitles()).toEqual([])

    // Late Run now reply lands while user is on the list.
    harness.runsScopes.length = 0
    await act(async () => {
      harness.getPendingRunNow()!.resolve(RUN_A_NEW)
      await flushMicrotasks()
    })

    // User stays on the list and no hidden Alpha run scope is fetched.
    expect(harness.visiblePageTitles()).toEqual([])
    expect(harness.runsScopes).not.toContain('auto-a')

    // Switching to Runs tab loads global runs (undefined scope), not Alpha's scope.
    harness.runsScopes.length = 0
    await harness.pressButtonWithText('Runs')
    expect(harness.runsScopes).toContain(undefined)
    expect(harness.runsScopes).not.toContain('auto-a')

    // Returning to Automations and opening Beta loads Beta's runs, not Alpha's.
    await harness.pressButtonWithText('Automations')
    harness.runsScopes.length = 0
    await harness.pressByLabel('Beta')
    expect(harness.visiblePageTitles()).toContain('Beta')
    expect(harness.runsScopes).toContain('auto-b')
    expect(harness.runsScopes).not.toContain('auto-a')
  })

  it('does not open Alpha run over Beta when user switches automations before Run now replies', async () => {
    const harness = await mountManager()

    await harness.pressByLabel('Alpha')
    await harness.pressButtonWithText('Run now')
    await harness.pressByLabel('back:Alpha')
    await harness.pressByLabel('Beta')
    expect(harness.visiblePageTitles()).toEqual(['Beta'])

    harness.runsScopes.length = 0
    await act(async () => {
      harness.getPendingRunNow()!.resolve(RUN_A_NEW)
      await flushMicrotasks()
    })

    expect(harness.visiblePageTitles()).toEqual(['Beta'])
    expect(harness.runsScopes).not.toContain('auto-a')
  })

  it('ignores a late Run now reply that arrives while Back is still sliding closed', async () => {
    const harness = await mountManager()

    await harness.pressByLabel('Alpha')
    await harness.pressButtonWithText('Run now')

    deferCloseTimings = true
    await harness.pressByLabel('back:Alpha')
    expect(pendingTimings.length).toBe(1)

    // Reply arrives mid-slide before closeThen callback fires.
    await act(async () => {
      harness.getPendingRunNow()!.resolve(RUN_A_NEW)
      await flushMicrotasks()
    })
    expect(harness.visiblePageTitles()).toEqual(['Alpha'])

    // Finish the close slide.
    deferCloseTimings = false
    await act(async () => {
      pendingTimings.shift()?.(true)
      await flushMicrotasks()
    })

    expect(harness.visiblePageTitles()).toEqual([])

    harness.runsScopes.length = 0
    await harness.pressByLabel('Beta')
    expect(harness.visiblePageTitles()).toEqual(['Beta'])
    expect(harness.runsScopes).toContain('auto-b')
    expect(harness.runsScopes).not.toContain('auto-a')
  })

  it('still opens the new run page when the user stays on the same automation detail', async () => {
    const harness = await mountManager()

    await harness.pressByLabel('Alpha')
    await harness.pressButtonWithText('Run now')
    await act(async () => {
      harness.getPendingRunNow()!.resolve(RUN_A_NEW)
      await flushMicrotasks()
    })

    expect(harness.visiblePageTitles()).toContain(RUN_A_NEW.title)
  })

  it('leaves the screen on Back from an automation it was opened on, never showing the list', async () => {
    const onLeave = vi.fn()
    const harness = await mountManager({
      startOnAutomation: 'auto-a',
      rooted: { leave: onLeave, openRuns: vi.fn() }
    })
    expect(harness.visiblePageTitles()).toContain('Alpha')

    await harness.pressByLabel('back:Alpha')

    expect(onLeave).toHaveBeenCalledTimes(1)
    expect(harness.visiblePageTitles()).toContain('Alpha')
    expect(harness.hasText('Beta')).toBe(false)
  })

  it('opens on a run it was opened on and leaves the screen on Back from it', async () => {
    const onLeave = vi.fn()
    const harness = await mountManager({
      startOnAutomation: 'auto-a',
      startOnRun: 'run-a-new',
      rooted: { leave: onLeave, openRuns: vi.fn() }
    })
    expect(harness.visiblePageTitles()).toContain(RUN_A_NEW.title)

    await harness.pressByLabel(`back:${RUN_A_NEW.title}`)

    expect(onLeave).toHaveBeenCalledTimes(1)
    expect(harness.visiblePageTitles()).toContain(RUN_A_NEW.title)
  })

  it('opens on its run when a cached list shows the automation before the client arrives', async () => {
    const harness = await mountManager({
      startOnAutomation: 'auto-a',
      startOnRun: 'run-a-new',
      rooted: { leave: vi.fn(), openRuns: vi.fn() },
      cachedBeforeClient: true
    })

    expect(harness.visiblePageTitles()).toContain(RUN_A_NEW.title)
  })

  it('opens the automation when the run it was opened on is gone', async () => {
    const harness = await mountManager({
      startOnAutomation: 'auto-a',
      startOnRun: 'run-gone',
      rooted: { leave: vi.fn(), openRuns: vi.fn() }
    })

    expect(harness.visiblePageTitles()).toContain('Alpha')
    expect(harness.visiblePageTitles()).not.toContain(RUN_A_NEW.title)
  })

  it('says an automation it was opened on is gone instead of listing the others', async () => {
    const harness = await mountManager({
      startOnAutomation: 'auto-gone',
      rooted: { leave: vi.fn(), openRuns: vi.fn() }
    })

    expect(harness.hasText('This automation no longer exists')).toBe(true)
    expect(harness.hasText('Alpha')).toBe(false)
  })

  it('offers Retry when a refresh fails before a cached list has the automation it was opened on', async () => {
    const harness = await mountManager({
      startOnAutomation: 'auto-c',
      rooted: { leave: vi.fn(), openRuns: vi.fn() },
      staleList: true
    })

    expect(harness.hasText('Retry')).toBe(true)
  })
})
