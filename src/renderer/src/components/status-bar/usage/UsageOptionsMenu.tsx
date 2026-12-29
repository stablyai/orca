import React, { useRef, useState } from 'react'
import { RefreshCw, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { DEFAULT_STATUS_BAR_ITEMS } from '#shared/status-bar/status-bar-defaults'
import { isPluginUsageProviderHiddenInStatusBar } from '#shared/status-bar/status-bar-plugin-usage-visibility'
import {
  isPluginUsageProviderId,
  type ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { appStoreActions } from '@/store/actions'
import { ProviderIcon } from './provider-usage-labels'
import { getUsageRowProviderName } from './usage-chip-title'

const COLLISION_PADDING = { top: 8, bottom: 32, left: 8, right: 8 } as const
const NO_PROVIDERS: readonly ProviderRateLimits[] = []
export const OPTIONS_MENU_ATTR = { 'data-usage-options-menu': '' } as const

/**
 * Lets a popup trigger also be a menu item, since Radix menus swallow Tab and only roving focus
 * reaches items. The item claims Enter/Space, so its select opens the popup; a pointer press
 * already toggled it, so that press's select must not reopen it.
 */
export function useTriggerMenuItem(setOpen: (open: boolean) => void) {
  const pressed = useRef(false)
  return {
    onPointerDownCapture: () => {
      pressed.current = true
    },
    onKeyDownCapture: () => {
      pressed.current = false
    },
    onSelect: (event: Event) => {
      event.preventDefault()
      if (!pressed.current) {
        setOpen(true)
      }
      pressed.current = false
    }
  }
}

/** Right-rail header refresh button paired beside UsageOptionsMenu. */
export function UsageHeaderRefreshButton({
  disabled,
  isRefreshing,
  onRefresh
}: {
  disabled: boolean
  isRefreshing: boolean
  onRefresh: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuItem
      asChild
      onSelect={(event) => {
        event.preventDefault()
        onRefresh()
      }}
      disabled={disabled}
    >
      <Button
        variant="ghost-muted"
        size="icon-xs"
        type="button"
        disabled={disabled}
        aria-label={t('auto.components.status.bar.StatusBar.3325d996cb', 'Refresh rate limits')}
      >
        <RefreshCw size={12} className={isRefreshing ? 'animate-spin' : ''} />
      </Button>
    </DropdownMenuItem>
  )
}

/** Header options button (sliders) for the usage popover: Detailed/Compact, Left/Used and Status bar providers. */
export function UsageOptionsMenu({
  providers = NO_PROVIDERS
}: {
  providers?: readonly ProviderRateLimits[]
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const hasOpened = useLatchedOpen(open)
  const title = t('auto.components.status.bar.UsageOptionsMenu.title', 'Usage options')
  const triggerItem = useTriggerMenuItem(setOpen)

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuItem asChild {...triggerItem}>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost-muted" size="icon-xs" type="button" aria-label={title}>
                <SlidersHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
          </DropdownMenuItem>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {title}
        </TooltipContent>
      </Tooltip>
      {hasOpened ? <UsageOptionsMenuContent providers={providers} /> : null}
    </DropdownMenu>
  )
}

function UsageOptionsMenuContent({
  providers
}: {
  providers: readonly ProviderRateLimits[]
}): React.JSX.Element {
  return (
    <DropdownMenuContent
      {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
      {...OPTIONS_MENU_ATTR}
      side="right"
      align="start"
      sideOffset={8}
      collisionPadding={COLLISION_PADDING}
      className="w-60"
    >
      <ViewToggle />
      <DisplayToggle />
      <StatusBarProvidersSection providers={providers} />
    </DropdownMenuContent>
  )
}

function StatusBarProvidersSection({
  providers
}: {
  providers: readonly ProviderRateLimits[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const statusBarItems = useAppStoreKey('statusBarItems') ?? DEFAULT_STATUS_BAR_ITEMS
  const hiddenPluginProviders = useAppStoreKey('hiddenStatusBarPluginUsageProviders') ?? []
  const { recordFeatureInteraction, toggleStatusBarItem, toggleStatusBarPluginUsageProvider } =
    appStoreActions

  if (providers.length === 0) {
    return null
  }

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>
        {t('auto.components.status.bar.UsageOptionsMenu.statusBar', 'Status bar')}
      </DropdownMenuLabel>
      <div className="max-h-56 overflow-y-auto scrollbar-sleek">
        {providers.map((p) => {
          const providerId = p.provider
          const checked = isPluginUsageProviderId(providerId)
            ? !isPluginUsageProviderHiddenInStatusBar(providerId, hiddenPluginProviders)
            : statusBarItems.includes(providerId)
          const label = getUsageRowProviderName(p)
          return (
            <DropdownMenuCheckboxItem
              key={providerId}
              data-status-bar-provider={providerId}
              checked={checked}
              onSelect={(event) => {
                // Keep the options menu open so users can toggle multiple providers in one pass.
                event.preventDefault()
              }}
              onCheckedChange={() => {
                recordFeatureInteraction('usage-tracking')
                if (isPluginUsageProviderId(providerId)) {
                  toggleStatusBarPluginUsageProvider(providerId)
                } else {
                  toggleStatusBarItem(providerId)
                }
              }}
            >
              <ProviderIcon provider={providerId} pluginIcon={p.pluginProvider?.icon} size={13} />
              <span className="truncate">{label}</span>
            </DropdownMenuCheckboxItem>
          )
        })}
      </div>
    </>
  )
}

function ViewToggle(): React.JSX.Element {
  const t = useTranslate()
  const mode = normalizeStatusBarUsageMode(useAppStoreKey('statusBarUsageMode'))
  const setMode = appStoreActions.setStatusBarUsageMode
  return (
    <MenuSegmentedToggle
      label={t('auto.components.status.bar.UsageOptionsMenu.view', 'View')}
      value={mode}
      onChange={setMode}
      options={[
        ['verbose', t('auto.components.status.bar.UsageRosterPanel.detailed', 'Detailed')],
        ['compact', t('auto.components.status.bar.UsageRosterPanel.compact', 'Compact')]
      ]}
    />
  )
}

function DisplayToggle(): React.JSX.Element {
  const t = useTranslate()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const setDisplay = appStoreActions.setUsagePercentageDisplay
  return (
    <MenuSegmentedToggle<UsagePercentageDisplay>
      label={t('auto.components.status.bar.UsageOptionsMenu.show', 'Show')}
      value={display}
      onChange={setDisplay}
      options={[
        ['remaining', t('auto.components.status.bar.AccountSwitchList.left', 'Left')],
        ['used', t('auto.components.status.bar.AccountSwitchList.used', 'Used')]
      ]}
    />
  )
}

function MenuSegmentedToggle<T extends string>({
  label,
  value,
  onChange,
  options
}: {
  label: string
  value: T
  onChange: (value: T) => void
  options: readonly (readonly [T, string])[]
}): React.JSX.Element {
  const labelId = React.useId()
  return (
    <>
      <DropdownMenuLabel id={labelId}>{label}</DropdownMenuLabel>
      <div className="px-2 pt-0.5 pb-1">
        <ToggleGroup
          aria-labelledby={labelId}
          type="single"
          value={value}
          onValueChange={(next) => {
            const match = options.find(([option]) => option === next)
            if (match) {
              onChange(match[0])
            }
          }}
          variant="segmented-card"
          size="sm"
        >
          {options.map(([option, text]) => (
            <DropdownMenuItem
              key={option}
              asChild
              onSelect={(event) => {
                // Why: keep the menu open so the change is visible right away.
                event.preventDefault()
                onChange(option)
              }}
            >
              <ToggleGroupItem
                value={option}
                // Why: the menu item's role would otherwise replace the toggle's.
                role="radio"
                // Capture primary pointer intent before Radix roving focus can consume the click.
                onPointerDownCapture={(event) => {
                  if (event.button === 0) {
                    onChange(option)
                  }
                }}
              >
                {text}
              </ToggleGroupItem>
            </DropdownMenuItem>
          ))}
        </ToggleGroup>
      </div>
    </>
  )
}
