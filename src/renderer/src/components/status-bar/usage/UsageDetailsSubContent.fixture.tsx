import { ChevronRight } from 'lucide-react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CodexResetActionButton } from '../accounts/CodexResetCredits'
import { UsageDetailsSubContentView } from './UsageDetailsSubContent'
import { USAGE_ROSTER_FOOTER_ROW_CLASS } from './UsageDetailsSubmenu'
import {
  buildAccountRowFromLimits,
  buildSingleProviderAccountRow,
  buildUsageDetailsSection,
  sortUsageDetailsSections
} from './usage-details-model'

const NOW = Date.now()
const MIN = 60_000
const noop = (): void => {}

function makeLimits(
  provider: ProviderRateLimits['provider'],
  partial: Partial<ProviderRateLimits>
): ProviderRateLimits {
  return {
    provider,
    status: 'ok',
    session: null,
    weekly: null,
    updatedAt: NOW - 2 * MIN,
    error: null,
    ...partial
  }
}

function buildSeededSections(
  display: 'remaining' | 'used',
  mode: 'normal' | 'atlimit' | 'stale-missing'
) {
  const codexProvider = makeLimits('codex', {
    planType: 'pro',
    weekly: {
      usedPercent: mode === 'atlimit' ? 100 : 79,
      windowMinutes: 10_080,
      resetsAt: NOW + 3480 * MIN,
      resetDescription: null
    }
  })
  const codexAccounts = [
    buildAccountRowFromLimits({
      id: 'ben',
      label: 'ben@example.test',
      sub: 'Pro',
      active: true,
      limits: codexProvider,
      isFetching: false,
      now: NOW
    }),
    buildAccountRowFromLimits({
      id: 'ada',
      label: 'ada@example.test',
      sub: 'Pro Max',
      active: false,
      limits: makeLimits('codex', {
        weekly: {
          usedPercent: 42,
          windowMinutes: 10_080,
          resetsAt: NOW + 3640 * MIN,
          resetDescription: null
        }
      }),
      isFetching: false,
      now: NOW
    }),
    buildAccountRowFromLimits({
      id: 'cy',
      label: 'cy@example.test',
      sub: 'Pro',
      active: false,
      limits:
        mode === 'stale-missing'
          ? null
          : makeLimits('codex', {
              weekly: {
                usedPercent: 70,
                windowMinutes: 10_080,
                resetsAt: NOW + 3479 * MIN,
                resetDescription: null
              }
            }),
      isFetching: false,
      signedOut: mode === 'stale-missing',
      now: NOW
    }),
    buildAccountRowFromLimits({
      id: 'dee',
      label: 'dee@example.test',
      sub: 'Pro',
      active: false,
      limits: makeLimits('codex', {
        status: mode === 'stale-missing' ? 'error' : 'ok',
        error: mode === 'stale-missing' ? 'Could not read usage · retry in 2m' : null,
        updatedAt: mode === 'stale-missing' ? NOW - 190 * MIN : NOW - 2 * MIN,
        weekly:
          mode === 'stale-missing'
            ? null
            : {
                usedPercent: 88,
                windowMinutes: 10_080,
                resetsAt: NOW + 3481 * MIN,
                resetDescription: null
              }
      }),
      isFetching: false,
      now: NOW
    })
  ]

  const claudeProvider = makeLimits('claude', {
    planType: 'max',
    session: {
      usedPercent: mode === 'atlimit' ? 100 : 36,
      windowMinutes: 300,
      resetsAt: NOW + 155 * MIN,
      resetDescription: null
    },
    weekly: {
      usedPercent: 29,
      windowMinutes: 10_080,
      resetsAt: NOW + 8370 * MIN,
      resetDescription: null
    }
  })
  const claudeAccounts = [
    buildAccountRowFromLimits({
      id: 'mia',
      label: 'mia@example.test',
      sub: 'Max',
      active: true,
      limits: claudeProvider,
      isFetching: false,
      now: NOW
    }),
    buildAccountRowFromLimits({
      id: 'lee',
      label: 'lee@example.test',
      sub: 'Pro',
      active: false,
      limits: null,
      isFetching: false,
      notChecked: true,
      now: NOW
    })
  ]

  const opencodeProvider = makeLimits('opencode-go', {
    session: {
      usedPercent: 3,
      windowMinutes: 300,
      resetsAt: NOW + 285 * MIN,
      resetDescription: null
    },
    weekly: {
      usedPercent: 34,
      windowMinutes: 10_080,
      resetsAt: NOW + 7830 * MIN,
      resetDescription: null
    },
    monthly: {
      usedPercent: 19,
      windowMinutes: 43_200,
      resetsAt: NOW + 32_310 * MIN,
      resetDescription: null
    }
  })

  const deepseekProvider = makeLimits('deepseek', {
    prepaidBalance: {
      available: true,
      entries: [{ currencyCode: 'USD', total: 42.1, granted: 0, toppedUp: 42.1 }]
    }
  })

  return sortUsageDetailsSections([
    buildUsageDetailsSection(codexProvider, codexAccounts, display, NOW),
    buildUsageDetailsSection(claudeProvider, claudeAccounts, display, NOW),
    buildUsageDetailsSection(
      opencodeProvider,
      [buildSingleProviderAccountRow(opencodeProvider, NOW)],
      display,
      NOW
    ),
    buildUsageDetailsSection(deepseekProvider, [], display, NOW)
  ])
}

export const usageDetailsNormal = defineFixture({
  width: 680,
  render: () => (
    <TooltipProvider>
      <div className="flex max-h-[640px] w-[620px] flex-col overflow-hidden rounded-[10px] border border-border bg-popover shadow-xl">
        <UsageDetailsSubContentView
          sections={buildSeededSections('remaining', 'normal')}
          display="remaining"
          now={NOW}
          oldestUpdatedAt={NOW - 2 * MIN}
          canSignIn={() => true}
          onSignIn={noop}
          onManageAccounts={noop}
        />
      </div>
    </TooltipProvider>
  )
})

export const usageDetailsAtLimitReset = defineFixture({
  width: 680,
  render: () => (
    <TooltipProvider>
      <div className="flex max-h-[640px] w-[620px] flex-col overflow-hidden rounded-[10px] border border-border bg-popover shadow-xl">
        <UsageDetailsSubContentView
          sections={buildSeededSections('remaining', 'atlimit')}
          display="remaining"
          now={NOW}
          oldestUpdatedAt={NOW - 2 * MIN}
          canSignIn={() => true}
          onSignIn={noop}
          onManageAccounts={noop}
          resetActionByProvider={{
            codex: (
              <CodexResetActionButton
                resetCreditCount={2}
                isRedeemingReset={false}
                onReset={noop}
              />
            ),
            claude: (
              <CodexResetActionButton
                resetCreditCount={1}
                isRedeemingReset={false}
                onReset={noop}
              />
            )
          }}
        />
      </div>
    </TooltipProvider>
  )
})

export const usageDetailsUsedMode = defineFixture({
  width: 680,
  render: () => (
    <TooltipProvider>
      <div className="flex max-h-[640px] w-[620px] flex-col overflow-hidden rounded-[10px] border border-border bg-popover shadow-xl">
        <UsageDetailsSubContentView
          sections={buildSeededSections('used', 'stale-missing')}
          display="used"
          now={NOW}
          oldestUpdatedAt={NOW - 190 * MIN}
          canSignIn={() => true}
          onSignIn={noop}
          onManageAccounts={noop}
        />
      </div>
    </TooltipProvider>
  )
})

function FooterRowsFixture({ subOpen }: { subOpen: boolean }) {
  return (
    <TooltipProvider>
      <div className="flex min-h-[240px] items-start p-4">
        <DropdownMenu open modal={false}>
          <DropdownMenuTrigger asChild>
            <button type="button" className="sr-only">
              Usage
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            side="bottom"
            variant="picker"
            className="w-[340px] overflow-hidden p-0"
          >
            <div className="px-3.5 py-2.5 text-[13px] text-muted-foreground">
              Cursor · Not configured
            </div>
            <div className="border-t border-border/70" />
            <DropdownMenuSub open={subOpen}>
              <DropdownMenuSubTrigger hideChevron className={USAGE_ROSTER_FOOTER_ROW_CLASS}>
                Usage details
                <ChevronRight size={14} className="text-muted-foreground" />
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                variant="picker"
                className="flex max-h-[320px] w-[420px] flex-col overflow-hidden"
              >
                <UsageDetailsSubContentView
                  sections={buildSeededSections('remaining', 'normal').slice(0, 1)}
                  display="remaining"
                  now={NOW}
                  oldestUpdatedAt={NOW - 2 * MIN}
                  canSignIn={() => true}
                  onSignIn={noop}
                  onManageAccounts={noop}
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem className={USAGE_ROSTER_FOOTER_ROW_CLASS}>
              Manage Accounts…
              <ChevronRight size={14} className="text-muted-foreground" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </TooltipProvider>
  )
}

export const usageDetailsFooterAtRest = defineFixture({
  width: 420,
  render: () => <FooterRowsFixture subOpen={false} />
})

export const usageDetailsFooterOpen = defineFixture({
  width: 840,
  render: () => <FooterRowsFixture subOpen={true} />
})
