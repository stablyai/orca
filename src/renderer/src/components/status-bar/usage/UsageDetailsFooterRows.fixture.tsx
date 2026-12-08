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
import { UsageDetailsSubContentView } from './UsageDetailsSubContent'
import { USAGE_ROSTER_FOOTER_ROW_CLASS } from './UsageDetailsSubmenu'
import { buildAccountRowFromLimits, buildUsageDetailsSection } from './usage-details-model'

const NOW = Date.now()
const MIN = 60_000
const noop = (): void => {}

const codexProvider: ProviderRateLimits = {
  provider: 'codex',
  status: 'ok',
  planType: 'pro',
  session: null,
  weekly: {
    usedPercent: 79,
    windowMinutes: 10_080,
    resetsAt: NOW + 3480 * MIN,
    resetDescription: null
  },
  updatedAt: NOW - 2 * MIN,
  error: null
}

const sampleSection = buildUsageDetailsSection(
  codexProvider,
  [
    buildAccountRowFromLimits({
      id: 'ben',
      label: 'ben@example.test',
      sub: 'Pro',
      active: true,
      limits: codexProvider,
      isFetching: false,
      now: NOW
    })
  ],
  'remaining',
  NOW
)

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
                  sections={[sampleSection]}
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
