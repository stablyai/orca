import React from 'react'
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getProviderDisplayName } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type {
  StatusBarUsageWindowOverrides,
  StatusBarUsageWindowProvider
} from '../../../../../shared/status-bar/status-bar-usage-window-preference'
import {
  getStatusBarUsageWindowPreference,
  isStatusBarUsageWindowProvider,
  setStatusBarUsageWindowPreference
} from '../../../../../shared/status-bar/status-bar-usage-window-preference'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { buildUsageWindowOptions } from './usage-window-option-labels'
import { OPTIONS_MENU_ATTR } from './status-bar-menu-handoff'

export function UsageWindowPreferenceSection({
  providers
}: {
  providers: readonly ProviderRateLimits[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const overrides = useAppStoreKey('statusBarUsageWindowOverrides')
  const candidates: {
    provider: StatusBarUsageWindowProvider
    limits: ProviderRateLimits | null
  }[] = providers.map((p) => ({ provider: p.provider, limits: p }))
  const seen = new Set(candidates.map((entry) => entry.provider))
  for (const key of Object.keys(overrides)) {
    if (isStatusBarUsageWindowProvider(key) && !seen.has(key)) {
      candidates.push({ provider: key, limits: null })
    }
  }
  if (candidates.length === 0) {
    return null
  }

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>
        {t('auto.components.status.bar.UsageWindowSelector.menuLabel', 'Status bar window')}
      </DropdownMenuLabel>
      {candidates.map(({ provider, limits }) => (
        <UsageWindowProviderSubmenu
          key={provider}
          provider={provider}
          limits={limits}
          overrides={overrides}
        />
      ))}
    </>
  )
}

function UsageWindowProviderSubmenu({
  provider,
  limits,
  overrides
}: {
  provider: StatusBarUsageWindowProvider
  limits: ProviderRateLimits | null
  overrides: StatusBarUsageWindowOverrides
}): React.JSX.Element {
  const t = useTranslate()
  const current = getStatusBarUsageWindowPreference(overrides, provider)
  const options = buildUsageWindowOptions(limits, t, current)
  const selectedLabel = options.find((option) => option.value === current)?.label
  const name = getProviderDisplayName(provider)

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <span className="flex w-full min-w-0 items-center justify-between gap-2">
          <span className="truncate">{name}</span>
          <span className="truncate text-2xs text-muted-foreground">
            {selectedLabel ?? t('auto.components.status.bar.UsageWindowSelector.auto', 'Auto')}
          </span>
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent {...OPTIONS_MENU_ATTR} className="w-48" variant="picker" scrollable>
        <DropdownMenuRadioGroup
          value={current}
          onValueChange={(next) => {
            appStoreActions.setStatusBarUsageWindowOverrides(
              setStatusBarUsageWindowPreference(overrides, provider, next)
            )
          }}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value} indicator="check">
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
