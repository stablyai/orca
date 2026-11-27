import type React from 'react'
import { useId } from 'react'
import type { StatusBarUsageFormat } from '../../../../../shared/status-bar/status-bar-usage-format'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useResetUndo } from '@/lib/notifications/reset-undo'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { formatUsageResetClock } from '../../status-bar/usage/usage-format-template'
import { localeHourCycle } from '#shared/i18n/time-format-preference'
import { getStatusBarUsageFormatEntry } from './appearance-status-bar-usage-format-search'
import { SettingsRow } from '../form-controls/SettingsFormControls'

type StatusBarUsageFormatSettingProps = {
  format: StatusBarUsageFormat
  onChange: (format: StatusBarUsageFormat) => void
}

const EXAMPLE_TEMPLATE =
  '{provider}[ | 5h: {5h} ({5h.reset})][ | 7d: {7d}][ | Fable: {fable}][ | 30d: {30d}]'

/** Template editor for the footer usage text. */
export function StatusBarUsageFormatSetting({
  format,
  onChange
}: StatusBarUsageFormatSettingProps): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const hintId = useId()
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
      localeHourCycle(locale) === 'h12'
        ? t(
            'auto.components.settings.StatusBarUsageFormatSetting.placeholder.resetAtClock',
            'reset clock time, e.g. {{time}}',
            {
              time: formatUsageResetClock(Date.UTC(2026, 0, 1, 20, 50), {
                locale,
                timeZone: 'UTC'
              })
            }
          )
        : t(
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
  const entry = getStatusBarUsageFormatEntry()
  const template = format.template
  const hasTemplate = template.trim().length > 0
  const offerUndo = useResetUndo({ label: entry.title, atDefault: template === '' })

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
              onClick={() => {
                onChange({ ...format, template: '' })
                offerUndo(() => onChange(format))
              }}
            >
              {t('auto.components.settings.StatusBarUsageFormatSetting.reset', 'Reset')}
            </Button>
          ) : null
        }
      />
      {/* Why full-width: templates run long, and the row's control slot would truncate them. */}
      <Input
        aria-label={entry.title}
        aria-describedby={hintId}
        value={template}
        placeholder={EXAMPLE_TEMPLATE}
        spellCheck={false}
        variant="code"
        className="h-8"
        onChange={(event) => onChange({ ...format, template: event.target.value })}
      />
      <span id={hintId} className="sr-only">
        {t(
          'auto.components.settings.StatusBarUsageFormatSetting.previewBuiltin',
          'Leave empty to use Orca’s built-in format.'
        )}
      </span>
      <div className="pb-[9px] text-2xs text-muted-foreground">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          {placeholders.map(([token, label]) => (
            <div key={token} className="contents">
              <dt className="font-mono">{token}</dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}
