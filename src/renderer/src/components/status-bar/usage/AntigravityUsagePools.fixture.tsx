import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { CURSOR_MODELS_BUCKET_NAME } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { AccountSwitchList } from '../accounts/AccountSwitchList'
import { AccountSwitchRowItem } from '../accounts/AccountSwitchRowItem'
import { AccountUsageGauge } from '../accounts/AccountUsageGauge'
import { ProviderIdentityCard } from '../accounts/ProviderIdentityCard'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { ProviderSegment } from './StatusBarProviderSegment'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

function win(usedPercent: number, windowMinutes: number, resetsInMs: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt: NOW + resetsInMs, resetDescription: null }
}

function agyLimits(opts: {
  geminiWeeklyUsed?: number
  gemini5hUsed?: number
  claudeWeeklyUsed?: number
}): ProviderRateLimits {
  const buckets: RateLimitBucket[] = []
  if (opts.geminiWeeklyUsed !== undefined) {
    buckets.push({
      id: 'gemini-weekly',
      name: 'Gemini Models · Weekly',
      group: 'Gemini Models',
      windowName: 'Weekly Limit Remaining',
      ...win(opts.geminiWeeklyUsed, 10_080, 4 * DAY + 3 * HOUR)
    })
  }
  if (opts.gemini5hUsed !== undefined) {
    buckets.push({
      id: 'gemini-5h',
      name: 'Gemini Models · 5h',
      group: 'Gemini Models',
      windowName: 'Five Hour Limit Remaining',
      ...win(opts.gemini5hUsed, 300, 2 * HOUR)
    })
  }
  if (opts.claudeWeeklyUsed !== undefined) {
    buckets.push({
      id: '3p-weekly',
      name: 'Claude and GPT models',
      group: 'Claude and GPT models',
      windowName: 'Weekly Limit Remaining',
      ...win(opts.claudeWeeklyUsed, 10_080, 3 * DAY + 3 * HOUR)
    })
  }
  const primaryWeekly = buckets.find((b) => b.id === 'gemini-weekly') ?? buckets[0] ?? null
  const primary5h = buckets.find((b) => b.id === 'gemini-5h') ?? null
  return {
    provider: 'antigravity',
    session: primary5h,
    weekly: primaryWeekly,
    buckets,
    updatedAt: NOW - 60_000,
    error: null,
    status: 'ok'
  }
}

const ISSUE_56466 = agyLimits({ geminiWeeklyUsed: 74, gemini5hUsed: 24, claudeWeeklyUsed: 100 })
const ACCOUNT_B = agyLimits({ geminiWeeklyUsed: 23, gemini5hUsed: 73, claudeWeeklyUsed: 100 })
const ACCOUNT_C = agyLimits({ geminiWeeklyUsed: 0, gemini5hUsed: 0, claudeWeeklyUsed: 52 })
const ACCOUNT_D = agyLimits({ geminiWeeklyUsed: 100, claudeWeeklyUsed: 20 })
const ACCOUNT_3P_ONLY = agyLimits({ claudeWeeklyUsed: 60 })

const ROSTER_PROVIDERS: ProviderRateLimits[] = [
  ISSUE_56466,
  {
    provider: 'claude',
    planType: 'max',
    session: win(18, 300, 3 * HOUR),
    weekly: win(42, 10_080, 4 * DAY),
    updatedAt: NOW - 60_000,
    error: null,
    status: 'ok'
  },
  {
    provider: 'cursor',
    planType: 'pro',
    session: null,
    weekly: null,
    buckets: [{ ...win(35, 43_200, 12 * DAY), name: CURSOR_MODELS_BUCKET_NAME }],
    updatedAt: NOW - 60_000,
    error: null,
    status: 'ok'
  }
]

const noop = (): void => {}
const cannotSignIn = (): boolean => false
const renderDetailsRow = (p: ProviderRateLimits, row: React.ReactNode): React.ReactNode => (
  <ProviderDetailsMenu provider={p} asSubmenu triggerContent={row} ariaLabel="Open usage details" />
)

function rosterFixture(display: UsagePercentageDisplay, width: number) {
  const maxWidthStyle = { maxWidth: width - 24 }
  return defineFixture({
    width,
    store: { usagePercentageDisplay: display, statusBarUsageMode: 'compact' },
    render: () => (
      <div className="flex h-[390px] flex-col gap-3 bg-background p-3">
        <div className="flex items-center gap-3 whitespace-nowrap rounded border border-border px-2 py-1 text-xs">
          {ROSTER_PROVIDERS.map((p) => (
            <ProviderSegment key={p.provider} p={p} display={display} mode="compact" />
          ))}
        </div>
        <DropdownMenu defaultOpen modal={false}>
          <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            variant="picker"
            className="w-[440px] max-w-[calc(100vw-1rem)]"
            style={maxWidthStyle}
          >
            <UsageRosterPanel
              providers={ROSTER_PROVIDERS}
              display={display}
              statusBarUsageMode="compact"
              onStatusBarUsageModeChange={noop}
              isRefreshing={false}
              onRefresh={noop}
              onOpenProvider={noop}
              onSignIn={noop}
              canSignIn={cannotSignIn}
              onManageAccounts={noop}
              onUsageDetails={noop}
              renderRow={renderDetailsRow}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    )
  })
}

function accountsFixture(display: UsagePercentageDisplay, width: number) {
  const maxWidthStyle = { maxWidth: width - 24 }
  const accounts = [
    { label: 'alpha@example.com', detail: 'Active', active: true, limits: ISSUE_56466 },
    { label: 'bravo@example.com', detail: 'Last read 6m ago', active: false, limits: ACCOUNT_B },
    { label: 'charlie@example.com', detail: 'Last read 12m ago', active: false, limits: ACCOUNT_C },
    { label: 'delta@example.com', detail: 'Last read 18m ago', active: false, limits: ACCOUNT_D },
    {
      label: 'echo@example.com',
      detail: 'Last read 25m ago',
      active: false,
      limits: ACCOUNT_3P_ONLY
    }
  ]
  return defineFixture({
    width,
    store: { usagePercentageDisplay: display },
    render: () => (
      <div className="h-[580px] bg-background p-3">
        <DropdownMenu defaultOpen modal={false}>
          <DropdownMenuTrigger>Antigravity</DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-[440px] max-w-[calc(100vw-1rem)]"
            style={maxWidthStyle}
          >
            <div className="p-2">
              <ProviderIdentityCard
                p={ISSUE_56466}
                accountLabel="alpha@example.com"
                usagePercentageDisplay={display}
                inMenu
              />
            </div>
            <AccountSwitchList heading="Accounts">
              {accounts.map((account) => (
                <AccountSwitchRowItem
                  key={account.label}
                  label={account.label}
                  detail={account.detail}
                  active={account.active}
                  disabled={account.active}
                >
                  <AccountUsageGauge limits={account.limits} isFetching={false} />
                </AccountSwitchRowItem>
              ))}
            </AccountSwitchList>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    )
  })
}

export const rosterCompactLeft = rosterFixture('remaining', 464)
export const rosterCompactUsed = rosterFixture('used', 464)
export const rosterCompactNarrow = rosterFixture('remaining', 340)
export const accountsListLeft = accountsFixture('remaining', 464)
export const accountsListUsed = accountsFixture('used', 464)
export const accountsListNarrow = accountsFixture('remaining', 324)
export const statusBarSummary = defineFixture({
  width: 640,
  store: { usagePercentageDisplay: 'remaining' },
  render: () => (
    <div className="flex flex-col gap-2 bg-background p-3 text-xs">
      <div className="flex items-center gap-3 whitespace-nowrap rounded border border-border px-2 py-1">
        <span className="w-20 shrink-0 text-muted-foreground">Detailed</span>
        <ProviderSegment p={ISSUE_56466} display="remaining" mode="verbose" />
      </div>
      <div className="flex items-center gap-3 whitespace-nowrap rounded border border-border px-2 py-1">
        <span className="w-20 shrink-0 text-muted-foreground">Compact</span>
        <ProviderSegment p={ISSUE_56466} display="remaining" mode="compact" />
      </div>
    </div>
  )
})
export const statusBarTemplate = defineFixture({
  width: 420,
  store: {
    usagePercentageDisplay: 'remaining',
    statusBarUsageFormat: { template: '5h {5h} · 7d {7d}' }
  },
  render: () => (
    <div className="flex items-center gap-3 whitespace-nowrap bg-background p-3 text-xs">
      <span className="w-20 shrink-0 text-muted-foreground">Template</span>
      <ProviderSegment p={ISSUE_56466} display="remaining" mode="verbose" />
    </div>
  )
})
