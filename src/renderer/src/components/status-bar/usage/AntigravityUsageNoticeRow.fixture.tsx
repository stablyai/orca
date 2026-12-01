import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { AntigravityUsageDisclaimerDialog } from './AntigravityUsageDisclaimerDialog'
import { AntigravityUsageMenu } from './AntigravityUsageMenu'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const MIN = 60_000

function win(usedPercent: number, windowMinutes: number, resetsInMs: number) {
  return { usedPercent, windowMinutes, resetsAt: NOW + resetsInMs, resetDescription: null }
}

const PROVIDERS: ProviderRateLimits[] = [
  {
    provider: 'zcode',
    planType: 'pro',
    session: win(33, 300, 39 * MIN),
    weekly: win(3, 10_080, 3 * 24 * 60 * MIN),
    updatedAt: NOW - 30_000,
    error: null,
    status: 'ok'
  },
  {
    provider: 'codex',
    planType: 'plus',
    session: win(0, 300, 299 * MIN),
    weekly: win(0, 10_080, 6 * 24 * 60 * MIN),
    updatedAt: NOW - 30_000,
    error: null,
    status: 'ok'
  }
]

const noop = (): void => {}

function Harness({
  mode,
  width,
  atRightEdge
}: {
  mode: StatusBarUsageMode
  width: number
  atRightEdge: boolean
}) {
  return (
    <div
      className={
        atRightEdge ? 'flex h-[400px] justify-end bg-background p-1' : 'h-[400px] bg-background p-3'
      }
    >
      <DropdownMenu defaultOpen modal={false}>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent
          align={atRightEdge ? 'end' : 'start'}
          collisionPadding={8}
          variant="picker"
          className="w-[440px] max-w-[calc(100vw-1rem)]"
          style={{ maxWidth: width - 24 }}
        >
          <UsageRosterPanel
            providers={PROVIDERS}
            showAntigravityNotice
            onEnableAntigravityUsage={noop}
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
            renderRow={(p, row) => (
              <ProviderDetailsMenu
                provider={p}
                asSubmenu
                triggerContent={row}
                ariaLabel="Open usage details"
              />
            )}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function fixture(mode: StatusBarUsageMode, width: number, focusInfo = false, atRightEdge = false) {
  return defineFixture({
    width,
    store: { usagePercentageDisplay: 'used', statusBarUsageMode: mode },
    render: () => <Harness mode={mode} width={width} atRightEdge={atRightEdge} />,
    ...(focusInfo
      ? {
          interact: async (frame: HTMLElement) => {
            // Why keyboard: arrow keys are how a menu reaches the ⓘ, and focus must open its tooltip.
            const menu = frame.ownerDocument.querySelector<HTMLElement>('[role="menu"]')
            menu?.focus()
            for (let i = 0; i < 12; i++) {
              const active = frame.ownerDocument.activeElement
              if (active?.hasAttribute('data-antigravity-usage-info')) {
                break
              }
              active?.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
              )
              await new Promise((resolve) => setTimeout(resolve, 20))
            }
            await new Promise((resolve) => setTimeout(resolve, 300))
          }
        }
      : {})
  })
}

export const detailed = fixture('verbose', 480)
export const compact = fixture('compact', 480)
export const detailedNarrow = fixture('verbose', 324)
export const compactNarrow = fixture('compact', 324)
export const detailedNarrowTooltip = fixture('verbose', 324, true)
export const compactNarrowTooltip = fixture('compact', 324, true)
export const detailedRightEdgeTooltip = fixture('verbose', 324, true, true)
export const compactRightEdgeTooltip = fixture('compact', 324, true, true)

const ANTIGRAVITY_SAMPLE: ProviderRateLimits = {
  provider: 'antigravity',
  session: null,
  weekly: win(34, 10_080, 3 * 24 * 60 * MIN),
  buckets: [
    {
      ...win(34, 10_080, 3 * 24 * 60 * MIN),
      name: 'Gemini models',
      group: 'Gemini models'
    },
    {
      ...win(12, 300, 3 * 60 * MIN),
      name: 'Claude models',
      group: 'Claude models'
    }
  ],
  updatedAt: NOW - 10_000,
  error: null,
  status: 'ok'
}

export const disclaimerDialog = defineFixture({
  width: 560,
  render: () => (
    <div className="h-[520px] bg-background p-4">
      <AntigravityUsageDisclaimerDialog open onOpenChange={noop} onConfirm={noop} />
    </div>
  )
})

export const enabledSubmenu = defineFixture({
  width: 820,
  store: { usagePercentageDisplay: 'used', statusBarUsageMode: 'verbose' },
  render: () => (
    <div className="h-[460px] bg-background p-3">
      <DropdownMenu defaultOpen modal={false}>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          collisionPadding={8}
          variant="picker"
          className="w-[400px] max-w-[calc(100vw-1rem)]"
        >
          <UsageRosterPanel
            providers={[...PROVIDERS, ANTIGRAVITY_SAMPLE]}
            display="used"
            statusBarUsageMode="verbose"
            onStatusBarUsageModeChange={noop}
            isRefreshing={false}
            onRefresh={noop}
            onOpenProvider={noop}
            onSignIn={noop}
            canSignIn={() => false}
            onManageAccounts={noop}
            onUsageDetails={noop}
            renderRow={(p, row) =>
              p.provider === 'antigravity' ? (
                <AntigravityUsageMenu
                  antigravity={p}
                  triggerContent={row}
                  onManageAccounts={noop}
                  onDisable={noop}
                />
              ) : (
                <ProviderDetailsMenu
                  provider={p}
                  asSubmenu
                  triggerContent={row}
                  ariaLabel="Open usage details"
                />
              )
            }
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
})
