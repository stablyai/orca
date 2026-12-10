import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderSegment } from './StatusBarProviderSegment'
import { UsageRosterPanel } from './UsageRosterPanel'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'

const now = Date.now()
const claude: ProviderRateLimits = {
  provider: 'claude',
  session: { usedPercent: 24, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: null,
  updatedAt: now,
  error: null,
  status: 'ok'
}
const codebuddy: ProviderRateLimits = {
  provider: 'codebuddy',
  session: null,
  weekly: null,
  creditBalance: { remaining: 678.25, expiresAt: Date.UTC(2026, 11, 31, 16) },
  updatedAt: now,
  error: null,
  status: 'ok'
}
const noop = (): void => {}

function BillingSurfaces({
  providers,
  mode
}: {
  providers: ProviderRateLimits[]
  mode: StatusBarUsageMode
}): React.JSX.Element {
  return (
    <div className="min-h-80 p-4">
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-4 rounded border border-border bg-card px-3 py-1.5 text-2xs"
          >
            {providers.map((p) => (
              <ProviderSegment key={p.provider} p={p} display="used" mode={mode} />
            ))}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[420px]" variant="picker">
          <UsageRosterPanel
            providers={providers}
            display="used"
            statusBarUsageMode={mode}
            onStatusBarUsageModeChange={noop}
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

export const beforeDetailed = defineFixture({
  width: 480,
  render: () => <BillingSurfaces providers={[claude]} mode="verbose" />
})
export const afterDetailed = defineFixture({
  width: 480,
  render: () => <BillingSurfaces providers={[claude, codebuddy]} mode="verbose" />
})
export const beforeCompact = defineFixture({
  width: 480,
  render: () => <BillingSurfaces providers={[claude]} mode="compact" />
})
export const afterCompact = defineFixture({
  width: 480,
  render: () => <BillingSurfaces providers={[claude, codebuddy]} mode="compact" />
})
