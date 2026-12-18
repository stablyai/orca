import React, { useRef, useState } from 'react'
import { RefreshCw, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { normalizeUsageOrder } from '../../../../../shared/agent-usage/display/usage-order'
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { appStoreActions } from '@/store/actions'

const COLLISION_PADDING = { top: 8, bottom: 32, left: 8, right: 8 } as const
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

/** Portaled usage header popovers (options and machine picker) sit outside the usage menu's DOM. */
export function isUsageOptionsMenuTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-usage-options-menu]') !== null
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

/** Header options button (sliders) for the usage popover: Detailed/Compact, order and Left/Used. */
export function UsageOptionsMenu(): React.JSX.Element {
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
      {hasOpened ? <UsageOptionsMenuContent /> : null}
    </DropdownMenu>
  )
}

function UsageOptionsMenuContent(): React.JSX.Element {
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
      <OrderSection />
      <DisplayToggle />
    </DropdownMenuContent>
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

function OrderSection(): React.JSX.Element {
  const t = useTranslate()
  const order = useAppStoreKey('usageOrder')
  const setOrder = appStoreActions.setUsageOrder
  const [listOpen, setListOpen] = useState(false)
  const triggerItem = useTriggerMenuItem(setListOpen)
  const label = t('auto.components.status.bar.UsageOptionsMenu.order', 'Order')
  return (
    <>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      <div className="px-2 pt-0.5 pb-1">
        <Select
          open={listOpen}
          onOpenChange={setListOpen}
          value={order}
          onValueChange={(value) => setOrder(normalizeUsageOrder(value))}
        >
          <DropdownMenuItem asChild {...triggerItem}>
            <SelectTrigger
              size="sm"
              density="compact"
              className="w-full"
              aria-label={label}
              // Why: the menu item's role would otherwise replace the trigger's.
              role="combobox"
            >
              <SelectValue />
            </SelectTrigger>
          </DropdownMenuItem>
          <SelectContent
            {...OPTIONS_MENU_ATTR}
            {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
            position="popper"
            align="start"
            collisionPadding={COLLISION_PADDING}
          >
            <SelectItem value="least-left">
              {t('auto.components.status.bar.UsageOptionsMenu.leastLeft', 'Least left first')}
            </SelectItem>
            <SelectItem value="most-left">
              {t('auto.components.status.bar.UsageOptionsMenu.mostLeft', 'Most left first')}
            </SelectItem>
            <SelectItem value="soonest-reset">
              {t('auto.components.status.bar.UsageOptionsMenu.soonestReset', 'Soonest reset first')}
            </SelectItem>
            <SelectItem value="fixed">
              {t('auto.components.status.bar.UsageOptionsMenu.fixedOrder', 'Fixed order')}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
    </>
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
