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
import { isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const HOUR = 3_600_000
const LONG_HOST = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmn'
const noop = (): void => {}

function base(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return { provider, session: null, weekly: null, updatedAt: NOW, error: null, status: 'ok' }
}

// Why these rows: the per-row actions next to the one-line labels — a note row and a
// not-configured row (no action), a delegated-refresh error (cut-off label + Refresh), a spent Codex week
// (Refresh + Use reset) and a healthy row (no action).
const PROVIDERS: ProviderRateLimits[] = [
  {
    ...base('claude'),
    usageMetadata: { ownerNotSetUp: { kind: 'claude-unknown', ownerLabel: LONG_HOST } }
  },
  {
    ...base('cursor'),
    usageMetadata: {
      ownerNotSetUp: { kind: 'not-configured', ownerLabel: LONG_HOST, signInSavedHereOnly: false }
    }
  },
  {
    ...base('grok'),
    status: 'error',
    error: 'Grok needs a refresh',
    usageMetadata: { failureKind: 'delegated-refresh-required' }
  },
  {
    ...base('codex'),
    planType: 'pro',
    session: {
      usedPercent: 40,
      windowMinutes: 300,
      resetsAt: NOW + 2 * HOUR,
      resetDescription: null
    },
    weekly: {
      usedPercent: 100,
      windowMinutes: 10_080,
      resetsAt: NOW + 30 * HOUR,
      resetDescription: null
    }
  },
  {
    ...base('opencode-go'),
    session: {
      usedPercent: 12,
      windowMinutes: 300,
      resetsAt: NOW + 4 * HOUR,
      resetDescription: null
    }
  }
]

function Harness({ popoverWidth }: { popoverWidth: number }): React.JSX.Element {
  const display = normalizeUsagePercentageDisplay(useAppStore((s) => s.usagePercentageDisplay))
  const mode = useAppStore((s) => s.statusBarUsageMode)
  const setMode = useAppStore((s) => s.setStatusBarUsageMode)
  return (
    <div className="h-[560px] bg-background p-3">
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
            // Same routing as the status bar: placeholders keep the default row, Codex gets Use reset.
            renderRow={(p, rowNode, renderRowWithAction) =>
              isOwnerNotSetUpPlaceholder(p) ? null : (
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
              )
            }
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function actionsFixture(popoverWidth: 280 | 320) {
  return defineFixture({
    width: popoverWidth + 24,
    store: { usagePercentageDisplay: 'used', statusBarUsageMode: 'compact' },
    render: () => <Harness popoverWidth={popoverWidth} />
  })
}

export const actions280 = actionsFixture(280)
export const actions320 = actionsFixture(320)

// Why German: longer copy cuts the error label off next to its Refresh action.
export const actionsGerman280 = defineFixture({
  ...actionsFixture(280),
  interact: () => setRendererUiLanguage('de')
})
