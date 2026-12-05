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

function rosterFor(host: string, many: boolean, notConfigured = false): ProviderRateLimits[] {
  const claude: ProviderRateLimits = {
    ...base('claude'),
    usageMetadata: {
      ownerNotSetUp: notConfigured
        ? { kind: 'not-configured', ownerLabel: host, signInSavedHereOnly: true }
        : { kind: 'claude-unknown', ownerLabel: host }
    }
  }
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
  notConfigured = false
) {
  const providers = rosterFor(host, many, notConfigured)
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
export const notConfigured280 = statusLabelFixture(LONG_HOST, false, 280, true)
export const notConfigured320 = statusLabelFixture(LONG_HOST, false, 320, true)
