import { useTranslate } from '@/i18n/use-translate'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { UsageRosterPanel } from './UsageRosterPanel'
import { ProviderSegment } from './StatusBarProviderSegment'
import { useAppStore } from '../../../store'

const noop = (): void => {}

// Why read the store: the header toggle flips the persisted setting, like the real status bar.
export function useFixtureDisplay(): UsagePercentageDisplay {
  return normalizeUsagePercentageDisplay(useAppStore((s) => s.usagePercentageDisplay))
}

export function RosterHarness({
  providers,
  mode,
  width
}: {
  providers: ProviderRateLimits[]
  mode: StatusBarUsageMode
  width: number
}): React.JSX.Element {
  const display = useFixtureDisplay()
  const t = useTranslate()
  return (
    <div className="flex h-[520px] flex-col gap-3 bg-background p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 whitespace-nowrap rounded border border-border px-2 py-1 text-xs">
        {providers
          .filter((p) => p.status !== 'unavailable')
          .map((p) => (
            <ProviderSegment key={p.provider} p={p} display={display} mode={mode} />
          ))}
      </div>
      <DropdownMenu defaultOpen modal={false}>
        <DropdownMenuTrigger>
          {t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          variant="picker"
          className="w-[440px] max-w-[calc(100vw-1rem)]"
          style={{ maxWidth: width - 24 }}
        >
          <UsageRosterPanel
            providers={providers}
            display={display}
            statusBarUsageMode={mode}
            onStatusBarUsageModeChange={noop}
            isRefreshing={false}
            onRefresh={noop}
            onOpenProvider={noop}
            onSignIn={noop}
            canSignIn={() => false}
            onManageAccounts={noop}
            onUsageDetails={noop}
            renderRow={(p, row) => (
              <ProviderDetailsMenu
                provider={p}
                asSubmenu
                triggerContent={row}
                ariaLabel={t(
                  'auto.components.status.bar.UsageRosterPanel.openDetails',
                  'Open usage details'
                )}
              />
            )}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

const NOW = Date.now()
export function win(
  usedPercent: number,
  windowMinutes: number,
  resetsInMs: number
): RateLimitWindow {
  return {
    usedPercent,
    windowMinutes,
    resetsAt: NOW + resetsInMs + 5_000,
    resetDescription: null
  }
}

export function base(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: NOW - 30_000,
    error: null,
    status: 'ok'
  }
}
