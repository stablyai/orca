import type React from 'react'
import { useMemo, useState } from 'react'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarUsageFormat } from '../../../../../shared/status-bar/status-bar-usage-format'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import {
  buildUsageFormatValues,
  renderUsageFormatTemplate
} from '../../status-bar/usage/usage-format-template'
import { getStatusBarUsageFormatEntry } from './appearance-status-bar-usage-format-search'
import { SettingsRow } from '../form-controls/SettingsFormControls'

type StatusBarUsageFormatSettingProps = {
  format: StatusBarUsageFormat
  onChange: (format: StatusBarUsageFormat) => void
}

const EXAMPLE_TEMPLATE =
  '{provider}[ | 5h: {5h} ({5h.reset})][ | 7d: {7d}][ | Fable: {fable}][ | 30d: {30d}]'
const EXAMPLE_ACCOUNTS_TEMPLATE = '| {account}[ 5h {5h}][ 7d {7d}]'
const SAMPLE_ACCOUNT_ALIAS = 'Work'
const ACCOUNT_PLACEHOLDER = '{account}'

/** Fixed sample so the preview reads meaningfully before any provider has reported usage. */
function sampleLimits(now: number): ProviderRateLimits {
  const hours = 60 * 60 * 1000
  return {
    provider: 'claude',
    session: {
      usedPercent: 14,
      windowMinutes: 300,
      resetsAt: now + 3.25 * hours,
      resetDescription: null
    },
    weekly: {
      usedPercent: 20,
      windowMinutes: 10080,
      resetsAt: now + 63 * hours,
      resetDescription: null
    },
    fableWeekly: {
      usedPercent: 37,
      windowMinutes: 10080,
      resetsAt: now + 63 * hours,
      resetDescription: null
    },
    updatedAt: now,
    error: null,
    status: 'ok'
  }
}

/** Template editor for the footer usage text, with a live preview rendered against sample limits. */
export function StatusBarUsageFormatSetting({
  format,
  onChange
}: StatusBarUsageFormatSettingProps): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const placeholders: readonly [string, string][] = [
    [
      '{provider}',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.provider',
        'provider name'
      )
    ],
    [
      '{plan}',
      t('auto.components.settings.StatusBarUsageFormatSetting.placeholder.plan', 'plan (Codex)')
    ],
    [
      '{5h} {7d} {fable} {30d}',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.windows',
        'window percentage'
      )
    ],
    [
      '{5h.reset}',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.reset',
        'time until reset, e.g. 3h 15m'
      )
    ],
    [
      '{5h.resetAt}',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.resetAt',
        'reset clock time, e.g. 20:50'
      )
    ],
    [
      '{buckets}',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.namedUsagePools',
        'named usage pools, e.g. Antigravity and Cursor plan pools'
      )
    ],
    [
      '[ … ]',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.optional',
        'dropped when a placeholder inside is empty'
      )
    ]
  ]
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const entry = getStatusBarUsageFormatEntry()
  const template = format.template
  const hasTemplate = template.trim().length > 0
  // Why: the sample's reset times are relative to `now`, so a mount-time clock keeps the preview stable.
  const [now] = useState(() => Date.now())
  const preview = useMemo(() => {
    if (!hasTemplate) {
      return null
    }
    return renderUsageFormatTemplate(
      template,
      buildUsageFormatValues(sampleLimits(now), { display, now, locale, t })
    )
  }, [display, hasTemplate, now, template, locale, t])
  const accountsTemplate = format.claudeAccounts ?? ''
  const accountsPreview = useMemo(() => {
    if (!accountsTemplate.trim()) {
      return null
    }
    return renderUsageFormatTemplate(accountsTemplate, {
      ...buildUsageFormatValues(sampleLimits(now), { display, now, locale, t }),
      account: SAMPLE_ACCOUNT_ALIAS
    })
  }, [accountsTemplate, display, now, locale, t])
  const accountsLabel = t(
    'auto.components.settings.StatusBarUsageFormatSetting.claudeAccountsLabel',
    'Saved Claude accounts (optional)'
  )

  return (
    <div className="space-y-2">
      <SettingsRow
        alignTop
        label={entry.title}
        description={entry.description}
        control={
          hasTemplate ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onChange({ ...format, template: '' })}
            >
              {t('auto.components.settings.StatusBarUsageFormatSetting.reset', 'Reset')}
            </Button>
          ) : null
        }
      />
      {/* Why full-width: templates run long, and the row's control slot would truncate them. */}
      <Input
        aria-label={entry.title}
        value={template}
        placeholder={EXAMPLE_TEMPLATE}
        spellCheck={false}
        variant="code"
        className="h-8"
        onChange={(event) => onChange({ ...format, template: event.target.value })}
      />
      <div className="space-y-1 text-[11px] text-muted-foreground">
        <div>
          <span className="text-foreground/80">
            {t('auto.components.settings.StatusBarUsageFormatSetting.previewLabel', 'Preview')}
            {': '}
          </span>
          {preview !== null ? (
            <span className="whitespace-pre font-mono tabular-nums text-foreground">{preview}</span>
          ) : (
            t(
              'auto.components.settings.StatusBarUsageFormatSetting.previewBuiltin',
              'Leave empty to use Orca’s built-in format.'
            )
          )}
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          {placeholders.map(([token, label]) => (
            <div key={token} className="contents">
              <dt className="font-mono">{token}</dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="space-y-1 pt-1 text-[11px] text-muted-foreground">
        <div className="text-foreground/80">{accountsLabel}</div>
        <div>
          {t(
            'auto.components.settings.StatusBarUsageFormatSetting.claudeAccountsDescription',
            'Repeated in the Claude chip for each saved account that is not in use and already has a reading. Leave empty to show only the account in use.'
          )}
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3">
          <dt className="font-mono">{ACCOUNT_PLACEHOLDER}</dt>
          <dd>
            {t(
              'auto.components.settings.StatusBarUsageFormatSetting.placeholder.account',
              'saved Claude account: its custom name, else a short code'
            )}
          </dd>
        </dl>
      </div>
      <Input
        aria-label={accountsLabel}
        value={accountsTemplate}
        placeholder={EXAMPLE_ACCOUNTS_TEMPLATE}
        spellCheck={false}
        variant="code"
        className="h-8"
        onChange={(event) => onChange({ ...format, claudeAccounts: event.target.value })}
      />
      {accountsPreview !== null ? (
        <div className="text-[11px] text-muted-foreground">
          <span className="text-foreground/80">
            {t('auto.components.settings.StatusBarUsageFormatSetting.previewLabel', 'Preview')}
            {': '}
          </span>
          <span className="whitespace-pre font-mono tabular-nums text-foreground">
            {accountsPreview}
          </span>
        </div>
      ) : null}
    </div>
  )
}
