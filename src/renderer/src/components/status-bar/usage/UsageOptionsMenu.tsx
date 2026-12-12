import React, { useRef, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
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
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { normalizeUsageMachine } from '../../../../../shared/agent-usage/display/usage-machine'
import { normalizeUsageOrder } from '../../../../../shared/agent-usage/display/usage-order'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { useUsageMachineOptions, type UsageMachineView } from './use-usage-host-options'
import { appStoreActions } from '@/store/actions'

const COLLISION_PADDING = { top: 8, bottom: 32, left: 8, right: 8 } as const
const FOLLOW_VALUE = 'current-workspace'
const OPTIONS_MENU_ATTR = { 'data-usage-options-menu': '' } as const

/**
 * Lets a popup trigger also be a menu item, since Radix menus swallow Tab and only roving focus
 * reaches items. The item claims Enter/Space, so its select opens the popup; a pointer press
 * already toggled it, so that press's select must not reopen it.
 */
function useTriggerMenuItem(setOpen: (open: boolean) => void) {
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

/**
 * Moving the pointer off the options button refocuses it and then the popover, which must not close
 * the options menu. Reaching another row must, since that row's submenu opens in the same place.
 */
function isUsageRowTarget(target: EventTarget | null, trigger: Element | null): boolean {
  return target instanceof Element && target !== trigger && target.role === 'menuitem'
}

/** The options menu and its portaled machine list sit outside the usage popover's DOM. */
export function isUsageOptionsMenuTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-usage-options-menu]') !== null
}

/** Header options button (sliders) for the usage popover: which machine, its order, and Left/Used. */
export function UsageOptionsMenu({ machine }: { machine?: UsageMachineView }): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const hasOpened = useLatchedOpen(open)
  const title = t('auto.components.status.bar.UsageOptionsMenu.title', 'Usage options')
  const triggerItem = useTriggerMenuItem(setOpen)
  const triggerRef = useRef<HTMLButtonElement>(null)

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuItem asChild {...triggerItem}>
            <DropdownMenuTrigger asChild>
              <Button
                ref={triggerRef}
                variant="ghost-muted"
                size="icon-xs"
                type="button"
                aria-label={title}
              >
                <SlidersHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
          </DropdownMenuItem>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {title}
        </TooltipContent>
      </Tooltip>
      {hasOpened ? <UsageOptionsMenuContent machine={machine} triggerRef={triggerRef} /> : null}
    </DropdownMenu>
  )
}

function UsageOptionsMenuContent({
  machine,
  triggerRef
}: {
  machine?: UsageMachineView
  triggerRef: React.RefObject<HTMLButtonElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const options = useUsageMachineOptions(machine?.pickedHostId ?? null)
  // Why not the option count: an unreachable machine is left out, but a pick must stay changeable.
  const showMachine =
    machine !== undefined && (machine.hasOtherMachines || machine.pickedHostId !== null)
  return (
    <DropdownMenuContent
      {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
      {...OPTIONS_MENU_ATTR}
      side="right"
      align="start"
      sideOffset={8}
      collisionPadding={COLLISION_PADDING}
      className={showMachine ? 'w-72' : 'w-60'}
      onFocusOutside={(event) => {
        if (!isUsageRowTarget(event.target, triggerRef.current)) {
          event.preventDefault()
        }
      }}
    >
      {showMachine && machine ? <MachineSection machine={machine} options={options} /> : null}
      <OrderSection />
      <DropdownMenuLabel>
        {t('auto.components.status.bar.UsageOptionsMenu.show', 'Show')}
      </DropdownMenuLabel>
      <div className="px-2 pt-0.5 pb-1">
        <DisplayToggle />
      </div>
    </DropdownMenuContent>
  )
}

function MachineSection({
  machine,
  options
}: {
  machine: UsageMachineView
  options: ReturnType<typeof useUsageMachineOptions>
}): React.JSX.Element {
  const t = useTranslate()
  const setUsageMachine = appStoreActions.setUsageMachine
  const [listOpen, setListOpen] = useState(false)
  const triggerItem = useTriggerMenuItem(setListOpen)
  const label = t('auto.components.status.bar.UsageOptionsMenu.machine', 'Machine')
  const followText = t(
    'auto.components.status.bar.UsageOptionsMenu.currentWorkspace',
    'Current workspace'
  )
  const picked = machine.pickedHostId
    ? options.find((option) => option.hostId === machine.pickedHostId)
    : undefined
  return (
    <>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      <div className="px-2 pt-0.5 pb-1">
        <Select
          open={listOpen}
          onOpenChange={setListOpen}
          value={machine.pickedHostId ?? FOLLOW_VALUE}
          onValueChange={(value) =>
            setUsageMachine(value === FOLLOW_VALUE ? null : normalizeUsageMachine(value))
          }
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
              {/* Why custom: the trigger joins the follow label with its machine, which no item text holds. */}
              <SelectValue>
                {picked ? (
                  <span className="min-w-0 truncate">{picked.label}</span>
                ) : (
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="shrink-0">{followText}</span>
                    {machine.followLabel ? (
                      <span className="min-w-0 truncate text-muted-foreground">
                        · {machine.followLabel}
                      </span>
                    ) : null}
                  </span>
                )}
              </SelectValue>
            </SelectTrigger>
          </DropdownMenuItem>
          <SelectContent
            {...OPTIONS_MENU_ATTR}
            {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
            position="popper"
            align="start"
            collisionPadding={COLLISION_PADDING}
          >
            <SelectItem value={FOLLOW_VALUE} description={machine.followLabel ?? undefined}>
              {followText}
            </SelectItem>
            <SelectSeparator />
            {options.map((option) => (
              <SelectItem
                key={option.hostId}
                value={option.hostId}
                description={
                  option.unreachable ? (
                    <span className="text-destructive">
                      {t('auto.components.status.bar.UsageOptionsMenu.unreachable', 'Can’t reach')}
                    </span>
                  ) : undefined
                }
              >
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </>
  )
}

function OrderSection(): React.JSX.Element {
  const t = useTranslate()
  const order = useAppStore((s) => s.usageOrder)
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
  const display = normalizeUsagePercentageDisplay(useAppStore((s) => s.usagePercentageDisplay))
  const setDisplay = appStoreActions.setUsagePercentageDisplay
  const item = (value: UsagePercentageDisplay, text: string): React.JSX.Element => (
    <DropdownMenuItem
      asChild
      onSelect={(event) => {
        // Why: keep the menu open so the flipped numbers are visible right away.
        event.preventDefault()
        setDisplay(value)
      }}
    >
      <ToggleGroupItem
        value={value}
        // Why: the menu item's role would otherwise replace the toggle's.
        role="radio"
        // Capture primary pointer intent before Radix roving focus can consume the click.
        onPointerDownCapture={(event) => {
          if (event.button === 0) {
            setDisplay(value)
          }
        }}
      >
        {text}
      </ToggleGroupItem>
    </DropdownMenuItem>
  )
  return (
    <ToggleGroup
      type="single"
      value={display}
      onValueChange={(value) => {
        if (value === 'remaining' || value === 'used') {
          setDisplay(value)
        }
      }}
      variant="segmented-card"
      size="sm"
    >
      {item('remaining', t('auto.components.status.bar.AccountSwitchList.left', 'Left'))}
      {item('used', t('auto.components.status.bar.AccountSwitchList.used', 'Used'))}
    </ToggleGroup>
  )
}
