import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeAccountsSnapshot, type AccountsSnapshot } from '../../accounts/accounts-snapshot'
import { UsageBar } from '../../accounts/usage/UsageBar'
import {
  setUsagePercentageDisplay,
  USAGE_PERCENTAGE_DISPLAY_KEY
} from '../../accounts/usage/usage-percentage-display-preference'
import type { HostProfile } from '../../host-catalog/host-profile'
import { MobileHomeUsageTab } from './MobileHomeUsageTab'

const asyncStorageStore = new Map<string, string>()

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn((key: string) => Promise.resolve(asyncStorageStore.get(key) ?? null)),
    setItem: vi.fn((key: string, value: string) => {
      asyncStorageStore.set(key, value)
      return Promise.resolve()
    }),
    removeItem: vi.fn((key: string) => {
      asyncStorageStore.delete(key)
      return Promise.resolve()
    })
  }
}))

vi.mock('react-native', () => {
  const React = require('react')
  class AnimatedValue {
    interpolate() {
      return 0
    }
    setValue() {}
  }
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(true),
      addEventListener: () => ({ remove: () => {} })
    },
    ActivityIndicator: 'ActivityIndicator',
    Animated: {
      Value: AnimatedValue,
      View: 'AnimatedView',
      ScrollView: 'ScrollView',
      event: () => () => {},
      loop: () => ({ start: () => {}, stop: () => {} }),
      timing: () => ({ start: () => {}, stop: () => {} })
    },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Easing: { linear: (v: number) => v },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
    Pressable: ({
      children,
      style,
      ...rest
    }: {
      children?: unknown
      style?: unknown
      [key: string]: unknown
    }) =>
      React.createElement(
        'Pressable',
        { ...rest, style: typeof style === 'function' ? style({ pressed: false }) : style },
        typeof children === 'function' ? children({ pressed: false }) : children
      ),
    ScrollView: 'ScrollView',
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: 'Text',
    View: 'View',
    useWindowDimensions: () => ({ width: 390, height: 844 })
  }
})

vi.mock('react-native-reanimated', () => ({
  default: { View: 'ReanimatedView' },
  Easing: { bezier: () => (v: number) => v },
  FadeIn: { duration: () => undefined },
  useAnimatedStyle: (fn: () => unknown) => fn(),
  useSharedValue: (initial: number) => ({ value: initial }),
  withTiming: (target: number) => target
}))

vi.mock('lucide-react-native', () => ({
  ChevronDown: 'ChevronDown',
  Gauge: 'Gauge',
  RefreshCw: 'RefreshCw'
}))

vi.mock('../../components/icons/MobileAgentIcon', () => ({
  MobileAgentIcon: 'MobileAgentIcon'
}))

vi.mock('../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))

vi.mock('../../components/sheets/PickerModal', () => ({
  PickerModal: () => null
}))

vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: null })
}))

const HOST: HostProfile = {
  id: 'host-1',
  name: 'MacBook Pro',
  endpoint: 'ws://127.0.0.1:6768',
  deviceToken: 'token-1',
  publicKeyB64: 'pk-1',
  lastConnected: 1_700_000_000_000
}

function multiProviderSnapshot(): AccountsSnapshot {
  return decodeAccountsSnapshot({
    claude: {
      accounts: [{ id: 'claude-1', email: 'alice@example.com' }],
      activeAccountId: 'claude-1'
    },
    codex: {
      accounts: [{ id: 'codex-1', email: 'bob@example.com', updatedAt: 1_700_000_000_000 }],
      activeAccountId: 'codex-1'
    },
    rateLimits: {
      claude: {
        provider: 'claude',
        session: { usedPercent: 20, windowMinutes: 300, resetsAt: null, resetDescription: null },
        weekly: { usedPercent: 65, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
        updatedAt: 1_700_000_000_000,
        error: null,
        status: 'ok',
        usageMetadata: {
          readingAccount: { accountId: 'claude-1', runtime: 'host', wslDistro: null }
        }
      },
      codex: {
        provider: 'codex',
        session: { usedPercent: 42, windowMinutes: 300, resetsAt: null, resetDescription: null },
        weekly: { usedPercent: 85, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
        updatedAt: 1_700_000_000_000,
        error: null,
        status: 'ok',
        usageMetadata: {
          readingAccount: { accountId: 'codex-1', runtime: 'host', wslDistro: null }
        }
      },
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: [],
      antigravity: {
        provider: 'antigravity',
        session: null,
        weekly: null,
        buckets: [
          {
            name: 'claude-sonnet',
            group: 'Claude and GPT models',
            usedPercent: 35,
            windowMinutes: 300,
            resetsAt: null,
            resetDescription: null
          }
        ],
        updatedAt: 1_700_000_000_000,
        error: null,
        status: 'ok'
      },
      grok: {
        provider: 'grok',
        session: null,
        weekly: { usedPercent: 15, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
        updatedAt: 1_700_000_000_000,
        error: null,
        status: 'ok'
      }
    }
  })
}

function emptySnapshot(): AccountsSnapshot {
  return decodeAccountsSnapshot({
    claude: { accounts: [], activeAccountId: null },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude: null,
      codex: null,
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    }
  })
}

function unmeteredOnlySnapshot(): AccountsSnapshot {
  return decodeAccountsSnapshot({
    claude: { accounts: [], activeAccountId: null },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude: null,
      codex: null,
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: [],
      grok: {
        provider: 'grok',
        session: null,
        weekly: null,
        updatedAt: 1_700_000_000_000,
        error: 'Grok usage is not available yet for Grok Build 2.0 sign-ins',
        status: 'unavailable',
        usageMetadata: { unsupportedUsage: true }
      },
      deepseek: {
        provider: 'deepseek',
        session: null,
        weekly: null,
        prepaidBalance: {
          available: true,
          balances: [{ currency: 'USD', totalBalance: '12.50' }]
        },
        updatedAt: 1_700_000_000_000,
        error: null,
        status: 'ok'
      }
    }
  })
}

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

function textValues(root: ReactTestInstance): string[] {
  return root
    .findAll((node) => isHost(node, 'Text'))
    .map((node) => {
      const children = node.props.children
      return Array.isArray(children) ? children.join('') : String(children ?? '')
    })
}

let tree: ReactTestRenderer | null = null

beforeEach(() => {
  asyncStorageStore.clear()
  setUsagePercentageDisplay('used')
})

afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

describe('MobileHomeUsageTab usage percentage display toggle', () => {
  it('switches between Used and Remaining across all providers, syncs Accounts UsageBar, persists, and exposes radio accessibility state', async () => {
    const snapshot = multiProviderSnapshot()

    await act(async () => {
      tree = create(
        createElement(
          'View',
          null,
          createElement(MobileHomeUsageTab, {
            active: true,
            hosts: [HOST],
            connectedHosts: [HOST],
            hostStates: { [HOST.id]: 'connected' },
            accountsByHost: { [HOST.id]: snapshot },
            stats: null,
            bottomInset: 0,
            onOpenAccounts: () => {}
          }),
          createElement(UsageBar, {
            label: '5h',
            usedPercent: 20,
            unavailable: false
          })
        )
      )
      await Promise.resolve()
    })

    const group = tree!.root.find((node) => node.props.accessibilityRole === 'radiogroup')
    expect(group.props.accessibilityLabel).toBe('Usage percentages')

    const usedRadio = tree!.root.find((node) => node.props.testID === 'home-usage-display-used')
    const remainingRadio = tree!.root.find(
      (node) => node.props.testID === 'home-usage-display-remaining'
    )

    expect(usedRadio.props.accessibilityRole).toBe('radio')
    expect(usedRadio.props.accessibilityLabel).toBe('Used')
    expect(usedRadio.props.accessibilityState).toEqual({ disabled: false, checked: true })
    expect(usedRadio.props['aria-checked']).toBe(true)

    expect(remainingRadio.props.accessibilityRole).toBe('radio')
    expect(remainingRadio.props.accessibilityLabel).toBe('Remaining')
    expect(remainingRadio.props.accessibilityState).toEqual({ disabled: false, checked: false })
    expect(remainingRadio.props['aria-checked']).toBe(false)

    const initialTexts = textValues(tree!.root)
    expect(initialTexts).toContain('20%')
    expect(initialTexts).toContain('65%')
    expect(initialTexts).toContain('42%')
    expect(initialTexts).toContain('85%')
    expect(initialTexts).toContain('35%')
    expect(initialTexts).toContain('15%')

    await act(async () => {
      remainingRadio.props.onPress()
      await Promise.resolve()
    })

    expect(usedRadio.props.accessibilityState).toEqual({ disabled: false, checked: false })
    expect(usedRadio.props['aria-checked']).toBe(false)
    expect(remainingRadio.props.accessibilityState).toEqual({ disabled: false, checked: true })
    expect(remainingRadio.props['aria-checked']).toBe(true)
    expect(asyncStorageStore.get(USAGE_PERCENTAGE_DISPLAY_KEY)).toBe('remaining')

    const remainingTexts = textValues(tree!.root)
    expect(remainingTexts).toContain('80% left')
    expect(remainingTexts).toContain('35% left')
    expect(remainingTexts).toContain('58% left')
    expect(remainingTexts).toContain('15% left')
    expect(remainingTexts).toContain('65% left')
    expect(remainingTexts).toContain('85% left')
    // Both Claude's 5h meter and the sibling Accounts UsageBar reflect 80% left.
    expect(remainingTexts.filter((text) => text === '80% left')).toHaveLength(2)

    await act(async () => {
      usedRadio.props.onPress()
      await Promise.resolve()
    })

    expect(usedRadio.props.accessibilityState).toEqual({ disabled: false, checked: true })
    expect(remainingRadio.props.accessibilityState).toEqual({ disabled: false, checked: false })
    expect(asyncStorageStore.get(USAGE_PERCENTAGE_DISPLAY_KEY)).toBe('used')

    const restoredTexts = textValues(tree!.root)
    expect(restoredTexts.filter((text) => text === '20%')).toHaveLength(2)
    expect(restoredTexts).toContain('65%')
    expect(restoredTexts).toContain('35%')
  })

  const noHosts: readonly HostProfile[] = []

  it.each([
    {
      name: 'no paired host',
      hosts: noHosts,
      connectedHosts: noHosts,
      hostStates: {},
      accountsByHost: {}
    },
    {
      name: 'disconnected host',
      hosts: [HOST],
      connectedHosts: noHosts,
      hostStates: { [HOST.id]: 'disconnected' as const },
      accountsByHost: { [HOST.id]: multiProviderSnapshot() }
    },
    {
      name: 'loading snapshot',
      hosts: [HOST],
      connectedHosts: [HOST],
      hostStates: { [HOST.id]: 'connected' as const },
      accountsByHost: {}
    },
    {
      name: 'empty usage snapshot',
      hosts: [HOST],
      connectedHosts: [HOST],
      hostStates: { [HOST.id]: 'connected' as const },
      accountsByHost: { [HOST.id]: emptySnapshot() }
    },
    {
      name: 'unmetered error and prepaid-balance-only cards',
      hosts: [HOST],
      connectedHosts: [HOST],
      hostStates: { [HOST.id]: 'connected' as const },
      accountsByHost: { [HOST.id]: unmeteredOnlySnapshot() }
    }
  ])('hides the display toggle when there are no percentage meters ($name)', async (scenario) => {
    await act(async () => {
      tree = create(
        createElement(MobileHomeUsageTab, {
          active: true,
          hosts: scenario.hosts,
          connectedHosts: scenario.connectedHosts,
          hostStates: scenario.hostStates,
          accountsByHost: scenario.accountsByHost,
          stats: null,
          bottomInset: 0,
          onOpenAccounts: () => {}
        })
      )
      await Promise.resolve()
    })

    expect(
      tree!.root.findAll((node) => node.props.accessibilityRole === 'radiogroup')
    ).toHaveLength(0)
  })
})
