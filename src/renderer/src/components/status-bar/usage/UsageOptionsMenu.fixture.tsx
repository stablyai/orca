import React, { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { CURSOR_MODELS_BUCKET_NAME } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { useAppStore } from '../../../store'
import {
  getAvailableStatusBarUsageItems,
  type StatusBarUsageAgentId
} from '../composition/StatusBarVisibilityMenu'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { ProviderSegment } from './StatusBarProviderSegment'
import { isUsageOptionsMenuTarget } from './UsageOptionsMenu'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const noop = (): void => {}

function win(usedPercent: number, windowMinutes: number, resetsInMs: number): RateLimitWindow {
  return {
    usedPercent,
    windowMinutes,
    resetsAt: NOW + resetsInMs + 5_000,
    resetDescription: null
  }
}

function base(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: NOW - 2 * MIN,
    error: null,
    status: 'ok'
  }
}

const SAMPLE_PROVIDERS: ProviderRateLimits[] = [
  {
    ...base('cursor'),
    planType: 'free',
    buckets: [{ ...win(64, 43_200, 12 * DAY), name: CURSOR_MODELS_BUCKET_NAME }]
  },
  { ...base('grok'), weekly: win(39, 10_080, 6 * DAY + 11 * HOUR) },
  {
    ...base('codex'),
    planType: 'pro',
    session: win(18, 300, 2 * HOUR),
    weekly: win(92, 10_080, 6 * DAY + 11 * HOUR)
  },
  {
    ...base('claude'),
    planType: 'max',
    session: win(86, 300, 3 * HOUR + 35 * MIN),
    weekly: win(72, 10_080, 4 * DAY + 23 * HOUR),
    fableWeekly: win(41, 10_080, 4 * DAY + 23 * HOUR)
  },
  { ...base('opencode-go'), session: win(0, 300, 4 * HOUR + 58 * MIN) }
]

const SAMPLE_DETECTED_AGENTS: NonNullable<
  Parameters<typeof getAvailableStatusBarUsageItems>[0]['detectedAgentIds']
> = ['claude', 'codex', 'gemini', 'grok']
const SAMPLE_STATUS_BAR_ITEMS: readonly StatusBarItem[] = [
  'claude',
  'codex',
  'cursor',
  'grok',
  'opencode-go'
]

function OptionsRosterHarness({
  mode: initialMode = 'compact'
}: {
  mode?: StatusBarUsageMode
}): React.JSX.Element {
  const t = useTranslate()
  const display = normalizeUsagePercentageDisplay(useAppStore((s) => s.usagePercentageDisplay))
  const [mode, setMode] = useState<StatusBarUsageMode>(initialMode)
  const [enabledItems, setEnabledItems] =
    useState<readonly StatusBarItem[]>(SAMPLE_STATUS_BAR_ITEMS)
  const agentItems = getAvailableStatusBarUsageItems({
    detectedAgentIds: SAMPLE_DETECTED_AGENTS,
    rateLimits: createEmptyRateLimitState(),
    statusBarItems: enabledItems,
    t
  })
  const toggleAgent = (id: StatusBarUsageAgentId): void => {
    setEnabledItems((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    )
  }
  return (
    <div className="flex h-[520px] flex-col gap-3 bg-background p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 whitespace-nowrap rounded border border-border px-2 py-1 text-xs">
        {SAMPLE_PROVIDERS.map((p) => (
          <ProviderSegment key={p.provider} p={p} display={display} mode={mode} />
        ))}
      </div>
      <DropdownMenu defaultOpen modal={false}>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          variant="picker"
          className="w-[440px] max-w-[calc(100vw-1rem)]"
          onInteractOutside={(event) => {
            if (isUsageOptionsMenuTarget(event.target)) {
              event.preventDefault()
            }
          }}
          onPointerDownOutside={(event) => {
            if (isUsageOptionsMenuTarget(event.target)) {
              event.preventDefault()
            }
          }}
        >
          <UsageRosterPanel
            providers={SAMPLE_PROVIDERS}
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
            agentItems={agentItems}
            onToggleAgent={toggleAgent}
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

export const header = defineFixture({
  width: 480,
  store: { usagePercentageDisplay: 'remaining', statusBarUsageMode: 'compact' },
  render: () => <OptionsRosterHarness />
})

export const menuOpen = defineFixture({
  width: 760,
  store: { usagePercentageDisplay: 'remaining', statusBarUsageMode: 'compact' },
  render: () => <OptionsRosterHarness />,
  interact: async (frame) => {
    const trigger = frame.ownerDocument.querySelector<HTMLElement>('[data-usage-options-trigger]')
    trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    trigger?.click()
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
})

export const agentsSubmenuOpen = defineFixture({
  width: 960,
  store: { usagePercentageDisplay: 'remaining', statusBarUsageMode: 'compact' },
  render: () => <OptionsRosterHarness />,
  interact: async (frame) => {
    const doc = frame.ownerDocument
    const trigger = doc.querySelector<HTMLElement>('[data-usage-options-trigger]')
    trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    trigger?.click()
    await new Promise((resolve) => setTimeout(resolve, 150))
    const agentsTrigger = doc.querySelector<HTMLElement>('[data-usage-options-agents-trigger]')
    agentsTrigger?.focus()
    agentsTrigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
})
