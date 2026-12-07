import React, { useLayoutEffect, useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import type { UiLanguage } from '../../../../../shared/i18n/ui-language'
import { useIntlLocale } from '@/i18n/use-translate'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { ResetRowAction } from '../accounts/CodexResetCredits'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { UsageRosterPanel } from './UsageRosterPanel'
import { renderStatusBarUsageRow } from './status-bar-usage-row-routes'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'

// Why these rows: every row-action state the roster can show, with the absence controls.
// - Codex: exhausted, Refresh + reset (two actions), reset caption.
// - Antigravity: exhausted pool (pool label + caption), Refresh.
// - Claude: a nearly spent scoped window flagged beside a healthy headline, no action.
// - Grok: retryable network error, Refresh, no reading.
// - Cursor: owner-not-set-up placeholder; DeepSeek: unverifiable owner. Neither offers Refresh.
// - Gemini: confirmed signed out, so a fixed Sign in chip instead of an action.

const NOW = Date.now()
const HOUR = 3_600_000
const DAY = 24 * HOUR

function win(usedPercent: number, windowMinutes: number, resetsInMs: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt: NOW + resetsInMs, resetDescription: null }
}

function base(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return { provider, session: null, weekly: null, updatedAt: NOW, error: null, status: 'ok' }
}

const PROVIDERS: ProviderRateLimits[] = [
  {
    ...base('codex'),
    planType: 'pro',
    session: win(100, 300, 2 * HOUR + 17 * 60_000),
    weekly: win(64, 10_080, 4 * DAY + 23 * HOUR),
    rateLimitResetCredits: { availableCount: 2, nextExpiresAt: null }
  },
  {
    ...base('antigravity'),
    weekly: win(100, 10_080, 5 * DAY + 10 * HOUR),
    buckets: [
      { ...win(100, 10_080, 5 * DAY + 10 * HOUR), name: 'Gemini models', group: 'Gemini models' },
      {
        ...win(40, 10_080, 5 * DAY + 3 * HOUR),
        name: 'Claude/GPT models',
        group: 'Claude/GPT models'
      }
    ]
  },
  {
    ...base('claude'),
    planType: 'max',
    session: win(41, 300, 3 * HOUR),
    weekly: win(38, 10_080, 4 * DAY),
    fableWeekly: win(96, 10_080, 4 * DAY)
  },
  {
    ...base('grok'),
    status: 'error',
    error: 'Network unreachable',
    usageMetadata: { failureKind: 'network' }
  },
  {
    ...base('cursor'),
    status: 'error',
    error: 'Not configured',
    usageMetadata: {
      failureKind: 'network',
      ownerNotSetUp: { kind: 'not-configured', ownerLabel: 'devbox', signInSavedHereOnly: false }
    }
  },
  {
    ...base('deepseek'),
    status: 'error',
    error: 'Unverified',
    usageMetadata: { failureKind: 'network', unverifiableOwner: true }
  },
  {
    ...base('gemini'),
    status: 'error',
    error: 'Signed out',
    usageMetadata: { failureKind: 'missing-credentials' }
  }
]

const OWNER_USAGE: OwnerUsageRateLimits = {
  owner: null,
  rateLimits: createEmptyRateLimitState(),
  accounts: null,
  remoteOwner: null,
  refreshRemote: null
}

const noop = (): void => {}

type Slot = { q: number; mode: StatusBarUsageMode }

/** Panel widths: the narrowest reachable (~223px), each stack threshold, and both query edges. */
const COMPACT_WIDTHS = [223, 251, 252, 275, 276, 338, 340, 342, 344, 398, 400, 402, 438]
const DETAILED_WIDTHS = [223, 276, 338, 340, 342, 438]
const SLOTS: Slot[] = [
  ...COMPACT_WIDTHS.map((q) => ({ q, mode: 'compact' as const })),
  ...DETAILED_WIDTHS.map((q) => ({ q, mode: 'verbose' as const }))
]
const SLOT_HEIGHT = 700

function SlotRoster({ slot, index }: { slot: Slot; index: number }): React.JSX.Element {
  return (
    <div className="absolute left-3" style={{ top: 40 + index * SLOT_HEIGHT }}>
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>
          <span className="text-[11px] text-muted-foreground">{`${slot.mode} · ${slot.q}px`}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          data-fixture-slot={index}
          side="bottom"
          align="start"
          sideOffset={4}
          avoidCollisions={false}
          variant="picker"
          // Why +2: the panel's container query reads the width inside the 1px borders.
          style={{ width: slot.q + 2, maxWidth: slot.q + 2 }}
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <UsageRosterPanel
            providers={PROVIDERS}
            display="used"
            statusBarUsageMode={slot.mode}
            onStatusBarUsageModeChange={noop}
            isRefreshing={false}
            onRefresh={noop}
            isProviderRefreshing={() => false}
            onRefreshProvider={noop}
            onOpenProvider={noop}
            onSignIn={noop}
            canSignIn={(provider) => provider === 'gemini'}
            onManageAccounts={noop}
            onUsageDetails={noop}
            renderRow={(p, row) =>
              p.provider === 'codex' ? (
                <ProviderDetailsMenu
                  provider={p}
                  ariaLabel="Open Codex details"
                  submenuRow={row.withExtraActions([
                    <ResetRowAction
                      key="reset"
                      resetCreditCount={2}
                      isRedeemingReset={false}
                      onReset={noop}
                    />
                  ])}
                />
              ) : (
                renderStatusBarUsageRow(p, row, OWNER_USAGE, 'Open usage details')
              )
            }
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

type Measurement = { slot: Slot; failures: string[]; captions: string }

function rect(element: Element | null): DOMRect | null {
  return element instanceof HTMLElement && element.offsetParent !== null
    ? element.getBoundingClientRect()
    : null
}

/** Checks one rendered roster: line-1 containment, fixed meter and value, floors, the strip. */
function measureSlot(content: HTMLElement): { failures: string[]; captions: string[] } {
  const failures: string[] = []
  const captions: string[] = []
  const panel = content.getBoundingClientRect()
  for (const group of content.querySelectorAll<HTMLElement>('[data-usage-row-group]')) {
    const key = group.getAttribute('data-usage-row-group')
    const groupBox = group.getBoundingClientRect()
    if (groupBox.right > panel.right + 0.5) {
      failures.push(`${key}: row past panel`)
    }
    const line = group.querySelector<HTMLElement>('[data-usage-row-line]')
    if (!line) {
      continue
    }
    const lineBox = line.getBoundingClientRect()
    const contentRight = lineBox.right - Number.parseFloat(getComputedStyle(line).paddingRight)
    const strip = group.querySelector('[data-usage-row-action]')?.parentElement
    const stripBox = rect(strip ?? null)
    // Why: a part stacked under the strip may use the padding the strip reserves on line 1.
    const limitFor = (box: DOMRect): number =>
      stripBox && box.top >= stripBox.bottom - 0.5 ? lineBox.right : contentRight
    for (const child of line.querySelectorAll<HTMLElement>(
      ':scope > *, [data-usage-summary] > *'
    )) {
      const box = rect(child)
      if (box && box.width > 0 && box.right > limitFor(box) + 0.5) {
        failures.push(
          `${key}: ${child.dataset.usageReset !== undefined ? 'caption' : 'child'} past line`
        )
      }
    }
    const summary = line.querySelector<HTMLElement>('[data-usage-summary]')
    if (summary) {
      const children = Array.from(summary.children)
      const meter = rect(children.at(-2) ?? null)
      const value = rect(children.at(-1) ?? null)
      if (!meter || Math.round(meter.width) !== 30) {
        failures.push(`${key}: meter ${meter?.width ?? 0}`)
      }
      if (!value || Math.round(value.width) !== 36) {
        failures.push(`${key}: value ${value?.width ?? 0}`)
      }
      const caption = rect(summary.querySelector('[data-usage-reset], [data-usage-scoped-urgent]'))
      if (caption && (caption.width < 39.5 || caption.width > 96.5)) {
        failures.push(`${key}: caption ${caption.width.toFixed(0)}`)
      }
      if (caption) {
        captions.push(`${key} ${caption.width.toFixed(0)}`)
      }
      const pool = rect(summary.querySelector('[data-usage-pool]'))
      if (pool && pool.width < 31.5) {
        failures.push(`${key}: pool ${pool.width.toFixed(0)}`)
      }
    }
    const name = line.children[1]
    if (
      name instanceof HTMLElement &&
      name.getBoundingClientRect().width < Math.min(56, name.scrollWidth) - 0.5
    ) {
      failures.push(`${key}: name ${name.getBoundingClientRect().width.toFixed(0)}`)
    }
    if (stripBox && (stripBox.right > groupBox.right + 0.5 || stripBox.left < contentRight - 0.5)) {
      failures.push(`${key}: strip overlaps line`)
    }
  }
  return { failures, captions }
}

function MeasurementTable({ language }: { language: UiLanguage }): React.JSX.Element {
  const locale = useIntlLocale()
  const [rows, setRows] = useState<Measurement[]>([])
  useLayoutEffect(() => {
    let frame = 0
    const run = (): void => {
      setRows(
        SLOTS.map((slot, index) => {
          const content = document.querySelector<HTMLElement>(`[data-fixture-slot="${index}"]`)
          const result = content ? measureSlot(content) : { failures: ['missing'], captions: [] }
          return { slot, failures: result.failures, captions: result.captions.join(', ') }
        })
      )
    }
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(run)
    })
    return () => cancelAnimationFrame(frame)
  }, [locale])
  const failed = rows.filter((row) => row.failures.length > 0).length
  return (
    <div
      data-usage-measurements={failed === 0 && rows.length > 0 ? 'pass' : 'fail'}
      className="absolute top-2 right-3 w-[420px] text-[10px] leading-4 text-foreground"
    >
      <div className="font-semibold">{`${language} · ${rows.length - failed}/${rows.length} slots contained`}</div>
      {rows.map(({ slot, failures, captions }) => (
        <div key={`${slot.mode}-${slot.q}`} className={failures.length ? 'text-destructive' : ''}>
          {`${slot.mode} ${slot.q}: ${failures.length ? failures.join('; ') : 'ok'}${captions ? ` · ${captions}` : ''}`}
        </div>
      ))}
    </div>
  )
}

function matrixFixture(language: UiLanguage) {
  return defineFixture({
    width: 900,
    store: { usagePercentageDisplay: 'used' },
    render: () => (
      <div className="relative bg-background" style={{ height: 40 + SLOTS.length * SLOT_HEIGHT }}>
        {SLOTS.map((slot, index) => (
          <SlotRoster key={`${slot.mode}-${slot.q}`} slot={slot} index={index} />
        ))}
        <MeasurementTable language={language} />
      </div>
    ),
    interact: async () => {
      await setRendererUiLanguage(language)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })
}

export const matrixEnglish = matrixFixture('en')
export const matrixGerman = matrixFixture('de')
export const matrixFrench = matrixFixture('fr')
