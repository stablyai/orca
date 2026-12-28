import type React from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { StatusBarItem } from '#shared/ui-chrome/ui-chrome-types'
import type {
  ProviderRateLimits,
  RateLimitState
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  getStatusBarUsageWindowPreference,
  isStatusBarUsageWindowProvider,
  setStatusBarUsageWindowPreference
} from '#shared/status-bar/status-bar-usage-window-preference'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import { buildUsageWindowOptions } from '../../status-bar/usage/usage-window-option-labels'
import { SettingsRow } from '../form-controls/SettingsFormControls'

const RATE_LIMIT_FIELD: Partial<Record<StatusBarItem, keyof RateLimitState>> = {
  claude: 'claude',
  codex: 'codex',
  gemini: 'gemini',
  antigravity: 'antigravity',
  'opencode-go': 'opencodeGo',
  kimi: 'kimi',
  minimax: 'minimax',
  grok: 'grok',
  cursor: 'cursor',
  copilot: 'copilot',
  zcode: 'zcode',
  muse: 'muse',
  deepseek: 'deepseek',
  'mistral-vibe': 'mistralVibe'
}

export function getStatusBarItemProviderLimits(
  rateLimits: RateLimitState,
  item: StatusBarItem
): ProviderRateLimits | null {
  const field = RATE_LIMIT_FIELD[item]
  const value = field ? rateLimits[field] : undefined
  return value !== null && typeof value === 'object' && 'session' in value ? value : null
}

export function StatusBarWindowSelect({
  item,
  limits
}: {
  item: StatusBarItem
  limits: ProviderRateLimits | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const overrides = useAppStoreKey('statusBarUsageWindowOverrides')
  if (!isStatusBarUsageWindowProvider(item)) {
    return null
  }
  const current = getStatusBarUsageWindowPreference(overrides, item)
  const options = buildUsageWindowOptions(limits, t, current)
  if (options.length <= 1) {
    return null
  }

  return (
    <SettingsRow
      label={getProviderDisplayName(item)}
      control={
        <Select
          value={current}
          onValueChange={(next) => {
            appStoreActions.setStatusBarUsageWindowOverrides(
              setStatusBarUsageWindowPreference(overrides, item, next)
            )
          }}
        >
          <SelectTrigger
            size="sm"
            density="compact"
            className="w-36"
            aria-label={t(
              'auto.components.settings.StatusBarWindowSelect.ariaLabel',
              '{{agent}} status bar window',
              { agent: getProviderDisplayName(item) }
            )}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
