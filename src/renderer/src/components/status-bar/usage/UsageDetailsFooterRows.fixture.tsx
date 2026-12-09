import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { Dialog } from '@/components/ui/dialog'
import type { UsageDetailsAgentSection } from './usage-details-model'
import type { UsageDetailsView } from '../../../../../shared/agent-usage/display/usage-details-view'
import { UsageDetailsDialogFrame } from './UsageDetailsDialog'
import { UsageDetailsSubContentView } from './UsageDetailsSubContent'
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
    }),
    buildAccountRowFromLimits({
      id: 'ada',
      label: 'ada@example.test',
      sub: 'Pro Max',
      active: false,
      limits: {
        ...codexProvider,
        weekly: {
          usedPercent: 42,
          windowMinutes: 10_080,
          resetsAt: NOW + 3600 * MIN,
          resetDescription: null
        }
      },
      isFetching: false,
      now: NOW
    })
  ],
  'remaining',
  NOW
)

function FooterRowsFixture() {
  const [modalOpen, setModalOpen] = useState(false)
  return (
    <TooltipProvider>
      <div className="flex min-h-[240px] items-start p-4">
        <DropdownMenu defaultOpen modal={false}>
          <DropdownMenuTrigger asChild>
            <button type="button" className="sr-only">
              Usage
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            side="bottom"
            variant="picker"
            className="w-[340px] overflow-hidden"
          >
            <div className="px-3.5 py-2.5 text-[13px] text-muted-foreground">
              Cursor · Not configured
            </div>
            <div className="border-t border-border/70" />
            <DropdownMenuItem variant="roster-row" onSelect={() => setModalOpen(true)}>
              Usage details
              <ChevronRight size={14} className="text-muted-foreground" />
            </DropdownMenuItem>
            <DropdownMenuItem variant="roster-row">
              Manage Accounts…
              <ChevronRight size={14} className="text-muted-foreground" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {modalOpen && <ViewSwitchFixture />}
      </div>
    </TooltipProvider>
  )
}

export const usageDetailsFooterAtRest = defineFixture({
  width: 420,
  render: () => <FooterRowsFixture />
})

export const usageDetailsFooterOpen = defineFixture({
  width: 1024,
  render: () => <ViewSwitchFixture />
})

const sampleSections = [sampleSection]

function ViewSwitchFixture({
  sections = sampleSections
}: {
  sections?: UsageDetailsAgentSection[]
}) {
  const [open, setOpen] = useState(true)
  const [view, setView] = useState<UsageDetailsView>('ring')
  return (
    <TooltipProvider>
      <Dialog open={open} onOpenChange={setOpen}>
        <UsageDetailsDialogFrame
          view={view}
          onViewChange={setView}
          hasCharts
          oldestUpdatedAt={NOW - 2 * MIN}
        >
          <UsageDetailsSubContentView
            sections={sections}
            display="remaining"
            view={view}
            readings={{ version: 1, series: {} }}
            now={NOW}
            canSignIn={() => true}
            onSignIn={noop}
            onManageAccounts={noop}
          />
        </UsageDetailsDialogFrame>
      </Dialog>
    </TooltipProvider>
  )
}

export const usageDetailsViewSwitch = defineFixture({
  width: 1024,
  render: () => <ViewSwitchFixture />
})

function buildAllAgentsSections() {
  const mkCodex = (usedPercent: number, resetsInMin: number): ProviderRateLimits => ({
    ...codexProvider,
    weekly: {
      usedPercent,
      windowMinutes: 10_080,
      resetsAt: NOW + resetsInMin * MIN,
      resetDescription: null
    }
  })
  const codex4 = buildUsageDetailsSection(
    codexProvider,
    [
      buildAccountRowFromLimits({
        id: 'ben',
        label: 'ben@example.test',
        sub: 'Pro',
        active: true,
        limits: mkCodex(79, 3480),
        isFetching: false,
        now: NOW
      }),
      buildAccountRowFromLimits({
        id: 'ada',
        label: 'ada@example.test',
        sub: 'Pro Max',
        active: false,
        limits: mkCodex(42, 3640),
        isFetching: false,
        now: NOW
      }),
      buildAccountRowFromLimits({
        id: 'cy',
        label: 'cy@example.test',
        sub: 'Pro',
        active: false,
        limits: mkCodex(70, 3479),
        isFetching: false,
        now: NOW
      }),
      buildAccountRowFromLimits({
        id: 'dee',
        label: 'dee@example.test',
        sub: 'Pro',
        active: false,
        limits: mkCodex(88, 3481),
        isFetching: false,
        now: NOW
      })
    ],
    'remaining',
    NOW
  )

  const claudeBase: ProviderRateLimits = {
    provider: 'claude',
    status: 'ok',
    planType: 'max',
    session: {
      usedPercent: 36,
      windowMinutes: 300,
      resetsAt: NOW + 155 * MIN,
      resetDescription: null
    },
    weekly: {
      usedPercent: 29,
      windowMinutes: 10_080,
      resetsAt: NOW + 8370 * MIN,
      resetDescription: null
    },
    updatedAt: NOW - 2 * MIN,
    error: null
  }
  const claudeSec = buildUsageDetailsSection(
    claudeBase,
    [
      buildAccountRowFromLimits({
        id: 'mia',
        label: 'mia@example.test',
        sub: 'Max',
        active: true,
        limits: claudeBase,
        isFetching: false,
        now: NOW
      }),
      buildAccountRowFromLimits({
        id: 'lee',
        label: 'lee@example.test',
        sub: 'Pro',
        active: false,
        limits: {
          ...claudeBase,
          session: {
            usedPercent: 64,
            windowMinutes: 300,
            resetsAt: NOW + 140 * MIN,
            resetDescription: null
          },
          weekly: {
            usedPercent: 58,
            windowMinutes: 10_080,
            resetsAt: NOW + 8120 * MIN,
            resetDescription: null
          }
        },
        isFetching: false,
        now: NOW
      })
    ],
    'remaining',
    NOW
  )

  const agyActiveLimits: ProviderRateLimits = {
    provider: 'antigravity',
    status: 'ok',
    session: null,
    weekly: null,
    buckets: [
      {
        name: 'Gemini · Weekly',
        usedPercent: 38,
        windowMinutes: 10_080,
        resetsAt: NOW + 3200 * MIN,
        resetDescription: null
      },
      {
        name: 'Gemini · 5h',
        usedPercent: 77,
        windowMinutes: 300,
        resetsAt: NOW + 180 * MIN,
        resetDescription: null
      },
      {
        name: 'Claude/GPT · Weekly',
        usedPercent: 100,
        windowMinutes: 10_080,
        resetsAt: NOW + 9500 * MIN,
        resetDescription: null
      },
      {
        name: 'Claude/GPT · 5h',
        usedPercent: 100,
        windowMinutes: 300,
        resetsAt: NOW + 290 * MIN,
        resetDescription: null
      }
    ],
    updatedAt: NOW - 2 * MIN,
    error: null
  }
  const agySec = buildUsageDetailsSection(
    agyActiveLimits,
    [
      buildAccountRowFromLimits({
        id: 'delta',
        label: 'delta@example.test',
        sub: null,
        active: false,
        limits: null,
        isFetching: false,
        notChecked: true,
        now: NOW
      }),
      buildAccountRowFromLimits({
        id: 'bren',
        label: 'bren@example.test',
        sub: null,
        active: true,
        limits: agyActiveLimits,
        isFetching: false,
        now: NOW
      })
    ],
    'remaining',
    NOW
  )
  return [codex4, claudeSec, agySec]
}

export const usageDetailsAllAgentsRing = defineFixture({
  width: 1440,
  render: () => <ViewSwitchFixture sections={buildAllAgentsSections()} />
})

export const usageDetailsAntigravity4Window = defineFixture({
  width: 1024,
  render: () => <ViewSwitchFixture sections={[buildAllAgentsSections()[2]]} />
})
