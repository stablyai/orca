import React from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { useAppStore } from '../../../store'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const HOUR = 3_600_000
// Why: an unbroken 40-character host is the worst case for the one-line status label.
const LONG_HOST = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmn'
const OTHER_PROVIDERS: ProviderRateLimits['provider'][] = [
  'codex',
  'gemini',
  'opencode-go',
  'kimi',
  'minimax',
  'grok',
  'antigravity',
  'cursor',
  'copilot',
  'zcode',
  'muse',
  'deepseek'
]
const noop = (): void => {}

function base(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return { provider, session: null, weekly: null, updatedAt: NOW, error: null, status: 'ok' }
}

// Why: hosts report Claude as unknown; other providers are "Not configured" there.
function notSetUp(provider: ProviderRateLimits['provider'], host: string): ProviderRateLimits {
  return {
    ...base(provider),
    usageMetadata: {
      ownerNotSetUp:
        provider === 'claude'
          ? { kind: 'claude-unknown', ownerLabel: host }
          : { kind: 'not-configured', ownerLabel: host, signInSavedHereOnly: true }
    }
  }
}

function rosterFor(
  host: string,
  many: boolean,
  provider: ProviderRateLimits['provider'] = 'claude'
): ProviderRateLimits[] {
  const claude = notSetUp(provider, host)
  if (!many) {
    return [claude]
  }
  return [
    claude,
    ...OTHER_PROVIDERS.map((provider, index) => ({
      ...base(provider),
      session: {
        usedPercent: (index * 17) % 100,
        windowMinutes: 300,
        resetsAt: NOW + (index + 1) * HOUR,
        resetDescription: null
      }
    }))
  ]
}

function Harness({
  providers,
  popoverWidth
}: {
  providers: ProviderRateLimits[]
  popoverWidth: number
}): React.JSX.Element {
  const display = normalizeUsagePercentageDisplay(useAppStore((s) => s.usagePercentageDisplay))
  const mode = useAppStore((s) => s.statusBarUsageMode)
  const setMode = useAppStore((s) => s.setStatusBarUsageMode)
  return (
    <div className="h-[540px] bg-background p-3">
      <DropdownMenu defaultOpen modal={false}>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          variant="picker"
          style={{ width: popoverWidth, maxHeight: 420 }}
        >
          <UsageRosterPanel
            providers={providers}
            display={display}
            statusBarUsageMode={mode}
            onStatusBarUsageModeChange={setMode}
            isRefreshing={false}
            onRefresh={noop}
            onOpenProvider={noop}
            onSignIn={noop}
            canSignIn={() => false}
            onManageAccounts={noop}
            onUsageDetails={noop}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function statusLabelFixture(
  host: string,
  many: boolean,
  popoverWidth: 280 | 320,
  provider: ProviderRateLimits['provider'] = 'claude'
) {
  const providers = rosterFor(host, many, provider)
  return defineFixture({
    width: popoverWidth + 24,
    store: { usagePercentageDisplay: 'used', statusBarUsageMode: 'compact' },
    render: () => <Harness providers={providers} popoverWidth={popoverWidth} />
  })
}

export const one280 = statusLabelFixture(LONG_HOST, false, 280)
export const one320 = statusLabelFixture(LONG_HOST, false, 320)
export const shortHost280 = statusLabelFixture('Remote Linux', false, 280)
export const many280 = statusLabelFixture(LONG_HOST, true, 280)
export const many320 = statusLabelFixture(LONG_HOST, true, 320)
export const cursorNotConfigured280 = statusLabelFixture(LONG_HOST, false, 280, 'cursor')
export const cursorNotConfigured320 = statusLabelFixture(LONG_HOST, false, 320, 'cursor')

// Why: the status changes under a focused row: short at load, cut off at 1.5s, another cut-off
// host at 3.5s (an Escape-dismissed reveal must stay closed), short again at 5.5s (drops the reveal).
const STATUS_STEPS: [number, string][] = [
  [1500, LONG_HOST],
  [3500, 'zyxwvutsrqponmlkjihgfedcbazyxwvutsrqponm'],
  [5500, 'Mac']
]

function StatusChangeHarness(): React.JSX.Element {
  const [host, setHost] = React.useState('Mac')
  React.useEffect(() => {
    const timers = STATUS_STEPS.map(([delay, next]) => setTimeout(() => setHost(next), delay))
    return () => timers.forEach(clearTimeout)
  }, [])
  return <Harness providers={[notSetUp('cursor', host)]} popoverWidth={280} />
}

export const cursorStatusChange280 = defineFixture({
  width: 304,
  store: { usagePercentageDisplay: 'used', statusBarUsageMode: 'compact' },
  render: () => <StatusChangeHarness />
})

export const empty280 = defineFixture({
  width: 304,
  render: () => <Harness providers={[]} popoverWidth={280} />
})
export const empty320 = defineFixture({
  width: 344,
  render: () => <Harness providers={[]} popoverWidth={320} />
})

// Why synthetic ids: one row per provider caps the real roster at 13, and rows key by provider id,
// so 22 rows need 10 extra unique ids ("claude-2" …), which render with the fallback Claude icon.
function syntheticClaudeId(index: number): ProviderRateLimits['provider'] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture-only ids; display name and icon fall back for unknown providers.
  return `claude-${index + 2}` as ProviderRateLimits['provider']
}

function crowdFixture(popoverWidth: 280 | 320) {
  // Cursor is "Not configured" here, so the scrolled end also has a cut-off label without a note.
  const providers = [
    ...rosterFor(LONG_HOST, true)
      .slice(1)
      .map((p) => (p.provider === 'cursor' ? notSetUp('cursor', LONG_HOST) : p)),
    ...Array.from({ length: 10 }, (_, index) => ({
      ...notSetUp('claude', `host-${index + 1}-${LONG_HOST}`),
      provider: syntheticClaudeId(index)
    }))
  ]
  return defineFixture({
    width: popoverWidth + 24,
    store: { usagePercentageDisplay: 'used', statusBarUsageMode: 'compact' },
    render: () => <Harness providers={providers} popoverWidth={popoverWidth} />
  })
}

export const crowd280 = crowdFixture(280)
export const crowd320 = crowdFixture(320)
