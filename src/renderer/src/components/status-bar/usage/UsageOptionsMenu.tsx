import React, { useRef, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  useInsideDropdownMenuContent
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
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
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

/** The options menu and its portaled machine list sit outside the usage popover's DOM. */
export function isUsageOptionsMenuTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-usage-options-menu]') !== null
}

/** Header options button (sliders) for the usage popover and Usage details: which machine, Detailed/Compact, and Left/Used. */
export function UsageOptionsMenu({
  machine,
  showView = true
}: {
  machine?: UsageMachineView
  /** Detailed/Compact only shapes the popover rows and status bar, so hosts without them hide it. */
  showView?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const hasOpened = useLatchedOpen(open)
  const title = t('auto.components.status.bar.UsageOptionsMenu.title', 'Usage options')
  const triggerItem = useTriggerMenuItem(setOpen)
  // Why: only inside a menu (the popover) must the button join its roving focus as an item.
  const insideMenu = useInsideDropdownMenuContent()
  const trigger = (
    <DropdownMenuTrigger asChild>
      <Button variant="ghost-muted" size="icon-xs" type="button" aria-label={title}>
        <SlidersHorizontal className="size-3.5" />
      </Button>
    </DropdownMenuTrigger>
  )

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          {insideMenu ? (
            <DropdownMenuItem asChild {...triggerItem}>
              {trigger}
            </DropdownMenuItem>
          ) : (
            trigger
          )}
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {title}
        </TooltipContent>
      </Tooltip>
      {hasOpened ? <UsageOptionsMenuContent machine={machine} showView={showView} /> : null}
    </DropdownMenu>
  )
}

function UsageOptionsMenuContent({
  machine,
  showView
}: {
  machine?: UsageMachineView
  showView: boolean
}): React.JSX.Element {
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
    >
      {showMachine && machine ? <MachineSection machine={machine} options={options} /> : null}
      {showView ? <ViewToggle /> : null}
      <DisplayToggle />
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

function ViewToggle(): React.JSX.Element {
  const t = useTranslate()
  const mode = normalizeStatusBarUsageMode(useAppStore((s) => s.statusBarUsageMode))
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
  const display = normalizeUsagePercentageDisplay(useAppStore((s) => s.usagePercentageDisplay))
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
