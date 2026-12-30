import { useId } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  SYSTEM_DEFAULT_USAGE_ACCOUNT_KEY,
  type AccountUsageSourceOverride,
  type ExternalUsageProvider,
  type ProviderUsageSourceSetting
} from '#shared/agent-usage/rate-limits/external-usage-source-types'
import { Input } from '../../../ui/input'

export type UsageSourceAccountRow = { id: string | null; label: string }

type AccountOverrideChange = (
  accountId: string | null,
  override: AccountUsageSourceOverride | null
) => void

function toOverrideForMode(
  mode: string,
  existing: AccountUsageSourceOverride | undefined
): AccountUsageSourceOverride | null {
  if (mode === 'inherit') {
    return null
  }
  if (mode !== 'external') {
    return { mode: 'native' }
  }
  return existing?.external
    ? { mode: 'external', external: existing.external }
    : { mode: 'external' }
}

function AccountUsageOverrideRow({
  provider,
  row,
  override,
  onOverrideChange
}: {
  provider: ExternalUsageProvider
  row: UsageSourceAccountRow
  override: AccountUsageSourceOverride | undefined
  onOverrideChange: AccountOverrideChange
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const modeValue = override ? override.mode : 'inherit'
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
      <span id={labelId} className="mr-auto min-w-0 truncate text-xs font-medium">
        {row.label}
      </span>
      <select
        data-provider={provider}
        aria-labelledby={labelId}
        className="h-7 rounded-md border border-border bg-background px-2 text-xs"
        value={modeValue}
        onChange={(e) => onOverrideChange(row.id, toOverrideForMode(e.target.value, override))}
      >
        <option value="inherit">{t('accounts.usageSources.modeInherit', 'Inherit')}</option>
        <option value="native">{t('accounts.usageSources.modeNative', 'Native')}</option>
        <option value="external">{t('accounts.usageSources.modeExternal', 'External')}</option>
      </select>
      {modeValue === 'external' && (
        <Input
          className="h-7 w-40"
          aria-labelledby={labelId}
          placeholder={t('accounts.usageSources.selector', 'Account selector')}
          value={override?.external?.accountSelector ?? ''}
          onChange={(e) =>
            onOverrideChange(row.id, {
              mode: 'external',
              // Spread keeps the override's own TTL and fallback when only the selector changes.
              external: {
                ...override?.external,
                command: override?.external?.command ?? '',
                accountSelector: e.target.value
              }
            })
          }
        />
      )}
    </div>
  )
}

/** One row per saved account: inherit the provider default, or force native or external for it. */
export function AccountUsageOverrides({
  provider,
  current,
  accountRows,
  onOverrideChange
}: {
  provider: ExternalUsageProvider
  current: ProviderUsageSourceSetting
  accountRows: readonly UsageSourceAccountRow[]
  onOverrideChange: AccountOverrideChange
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2 pt-2">
      <div className="text-sm font-medium">
        {t('accounts.usageSources.perAccount', 'Per-account overrides')}
      </div>
      {accountRows.map((row) => {
        const key = row.id ?? SYSTEM_DEFAULT_USAGE_ACCOUNT_KEY
        return (
          <AccountUsageOverrideRow
            key={key}
            provider={provider}
            row={row}
            override={current.accounts?.[key]}
            onOverrideChange={onOverrideChange}
          />
        )
      })}
    </div>
  )
}
