import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { useAppStore } from '../../../store'
import { CodexResetActionButton } from '../accounts/CodexResetCredits'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const HOUR = 3_600_000
const noop = (): void => {}

const PROVIDERS: ProviderRateLimits[] = [
  {
    provider: 'codex',
    status: 'ok',
    planType: 'pro',
    session: {
      usedPercent: 100,
      windowMinutes: 300,
      resetsAt: NOW + 2 * HOUR,
      resetDescription: null
    },
    weekly: {
      usedPercent: 92,
      windowMinutes: 10_080,
      resetsAt: NOW + 30 * HOUR,
      resetDescription: null
    },
    updatedAt: NOW,
    error: null
  },
  {
    provider: 'opencode-go',
    status: 'ok',
    session: {
      usedPercent: 12,
      windowMinutes: 300,
      resetsAt: NOW + 4 * HOUR,
      resetDescription: null
    },
    weekly: null,
    updatedAt: NOW,
    error: null
  }
]

// Why: the reset action renders in the Codex trigger row, the same slot the status bar uses.
function Harness({ popoverWidth }: { popoverWidth: number }): React.JSX.Element {
  const display = normalizeUsagePercentageDisplay(useAppStore((s) => s.usagePercentageDisplay))
  const mode = useAppStore((s) => s.statusBarUsageMode)
  const setMode = useAppStore((s) => s.setStatusBarUsageMode)
  return (
    <div className="h-[460px] bg-background p-3 pt-24">
      <DropdownMenu defaultOpen modal={false}>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent align="start" variant="picker" style={{ width: popoverWidth }}>
          <UsageRosterPanel
            providers={PROVIDERS}
            display={display}
            statusBarUsageMode={mode}
            onStatusBarUsageModeChange={setMode}
            isRefreshing={false}
            onRefresh={noop}
            isProviderRefreshing={() => false}
            onRefreshProvider={noop}
            onOpenProvider={noop}
            onSignIn={noop}
            canSignIn={() => false}
            onManageAccounts={noop}
            onUsageDetails={noop}
            renderRow={(p, rowNode, renderRowWithAction) => (
              <ProviderDetailsMenu
                provider={p}
                asSubmenu
                ariaLabel="Open usage details"
                triggerContent={
                  p.provider === 'codex'
                    ? renderRowWithAction(
                        <CodexResetActionButton
                          resetCreditCount={2}
                          isRedeemingReset={false}
                          onReset={noop}
                          stopRowEvents
                        />
                      )
                    : rowNode
                }
              />
            )}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function actionsFixture(popoverWidth: number, mode: 'compact' | 'verbose' = 'compact') {
  return defineFixture({
    width: popoverWidth + 24,
    store: { usagePercentageDisplay: 'used', statusBarUsageMode: mode },
    render: () => <Harness popoverWidth={popoverWidth} />
  })
}

export const narrow280 = actionsFixture(280)
export const narrow320 = actionsFixture(320)
export const wide440 = actionsFixture(440)
export const detailed280 = actionsFixture(280, 'verbose')
export const german280 = defineFixture({
  ...actionsFixture(280),
  interact: () => setRendererUiLanguage('de')
})
