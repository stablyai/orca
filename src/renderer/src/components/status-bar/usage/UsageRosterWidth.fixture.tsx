import { defineFixture } from '../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import type { UiLanguage } from '../../../../../shared/i18n/ui-language'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { CodexResetActionButton } from '../accounts/CodexResetCredits'
import { UsageRosterPanel } from './UsageRosterPanel'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'

const noop = (): void => {}
const usageWindow = (usedPercent: number): RateLimitWindow => ({
  usedPercent,
  windowMinutes: 300,
  resetsAt: Date.UTC(2100, 0, 1),
  resetDescription: null
})
const base = (provider: ProviderRateLimits['provider']): ProviderRateLimits => ({
  provider,
  status: 'ok',
  session: usageWindow(100),
  weekly: null,
  error: null,
  updatedAt: 1
})
const providers: ProviderRateLimits[] = [
  { ...base('codex'), rateLimitResetCredits: { availableCount: 2, nextExpiresAt: null } },
  { ...base('claude'), session: usageWindow(41), fableWeekly: usageWindow(96) },
  {
    ...base('antigravity'),
    buckets: [{ ...usageWindow(100), name: 'Gemini models', group: 'Gemini models' }]
  }
]
const slots = [
  ...[223, 251, 252, 275, 276, 280, 338, 340, 342, 344, 398, 400, 402, 438].map((q) => ({
    q,
    mode: 'compact' as const
  })),
  ...[223, 276, 338, 340, 342, 438].map((q) => ({ q, mode: 'verbose' as const }))
]

function matrix(language: UiLanguage) {
  return defineFixture({
    width: 900,
    store: { usagePercentageDisplay: 'used' },
    render: () => (
      <div style={{ height: slots.length * 440 }}>
        {slots.map(({ q, mode }, index) => (
          <div key={`${q}-${mode}`} className="absolute left-3" style={{ top: 30 + index * 440 }}>
            <DropdownMenu open modal={false}>
              <DropdownMenuTrigger>
                {mode} {q}px
              </DropdownMenuTrigger>
              <DropdownMenuContent
                data-width-probe={q}
                align="start"
                variant="picker"
                avoidCollisions={false}
                style={{ width: q + 2, maxWidth: q + 2, animation: 'none' }}
                onOpenAutoFocus={(event) => event.preventDefault()}
              >
                <UsageRosterPanel
                  providers={providers}
                  display="used"
                  statusBarUsageMode={mode}
                  onStatusBarUsageModeChange={noop}
                  isRefreshing={false}
                  onRefresh={noop}
                  onRefreshProvider={noop}
                  onOpenProvider={noop}
                  onSignIn={noop}
                  canSignIn={() => false}
                  onManageAccounts={noop}
                  onUsageDetails={noop}
                  renderRow={(p, _row, buildRow) => (
                    <ProviderDetailsMenu
                      provider={p}
                      asSubmenu
                      ariaLabel="Usage details"
                      triggerContent={buildRow(
                        p.provider === 'codex' ? (
                          <CodexResetActionButton
                            resetCreditCount={2}
                            isRedeemingReset={false}
                            onReset={noop}
                            stopRowEvents
                          />
                        ) : null
                      )}
                    />
                  )}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ))}
        <output data-width-results className="absolute top-3 right-3 w-96 text-xs" />
      </div>
    ),
    interact: async () => {
      await setRendererUiLanguage(language)
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      const failures: string[] = []
      for (const panel of document.querySelectorAll<HTMLElement>('[data-width-probe]')) {
        for (const line of panel.querySelectorAll<HTMLElement>('[data-usage-row-line]')) {
          const box = line.getBoundingClientRect()
          for (const child of line.querySelectorAll<HTMLElement>(
            ':scope > *, [data-usage-summary] > *, [data-usage-row-actions] button'
          )) {
            if (getComputedStyle(child).display === 'none') {
              continue
            }
            const rect = child.getBoundingClientRect()
            if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5) {
              failures.push(`${panel.dataset.widthProbe}: overflow`)
            }
          }
          const summary = line.querySelector('[data-usage-summary]')
          if (
            summary &&
            (summary.lastElementChild!.getBoundingClientRect().width !== 36 ||
              summary.lastElementChild!.previousElementSibling!.getBoundingClientRect().width !==
                30)
          ) {
            failures.push(`${panel.dataset.widthProbe}: meter/value shrank`)
          }
          if (line.children[1].getBoundingClientRect().width < 55.5) {
            failures.push(`${panel.dataset.widthProbe}: name shrank`)
          }
        }
      }
      document.querySelector('[data-width-results]')!.textContent =
        `${language}: ${failures.length ? failures.join('; ') : `${slots.length}/${slots.length} contained`}`
      if (failures.length) {
        throw new Error(failures.join('; '))
      }
    }
  })
}

export const matrixEnglish = matrix('en')
export const matrixGerman = matrix('de')
export const matrixFrench = matrix('fr')
