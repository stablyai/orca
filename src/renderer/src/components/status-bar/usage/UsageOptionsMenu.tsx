import React, { useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import type {
  StatusBarUsageAgentId,
  StatusBarUsageAgentItem
} from '../composition/StatusBarVisibilityMenu'

const COLLISION_PADDING = { top: 8, bottom: 32, left: 8, right: 8 } as const

export function isUsageOptionsMenuTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-usage-options-menu]') !== null
}

/** Header options button (sliders) for the usage popover: display mode, status bar density, and visible agents. */
export function UsageOptionsMenu({
  display,
  onDisplayChange,
  statusBarUsageMode,
  onStatusBarUsageModeChange,
  agentItems,
  onToggleAgent
}: {
  display: UsagePercentageDisplay
  onDisplayChange?: (next: UsagePercentageDisplay) => void
  statusBarUsageMode: StatusBarUsageMode
  onStatusBarUsageModeChange: (mode: StatusBarUsageMode) => void
  agentItems?: readonly StatusBarUsageAgentItem[]
  onToggleAgent?: (id: StatusBarUsageAgentId) => void
}): React.JSX.Element {
  const t = useTranslate()
  const storeSetDisplay = useAppStore((s) => s.setUsagePercentageDisplay)
  const setDisplay = onDisplayChange ?? storeSetDisplay
  const [open, setOpen] = useState(false)
  const hasOpened = useLatchedOpen(open)
  const title = t('auto.components.status.bar.UsageOptionsMenu.title', 'Usage options')
  const shownAgents = agentItems ? agentItems.filter((item) => item.checked).length : 0

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              type="button"
              aria-label={title}
              data-usage-options-trigger=""
            >
              <SlidersHorizontal className="size-3.5" strokeWidth={2.25} />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {title}
        </TooltipContent>
      </Tooltip>
      {hasOpened ? (
        <DropdownMenuContent
          {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
          data-usage-options-menu=""
          side="right"
          align="start"
          sideOffset={8}
          collisionPadding={COLLISION_PADDING}
          className="w-60"
        >
          <DropdownMenuLabel>
            {t('auto.components.status.bar.UsageOptionsMenu.show', 'Show')}
          </DropdownMenuLabel>
          <div className="px-2 pt-0.5 pb-1">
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
              <DropdownMenuItem
                asChild
                onSelect={(event) => {
                  event.preventDefault()
                  setDisplay('remaining')
                }}
              >
                <ToggleGroupItem
                  value="remaining"
                  // Capture primary pointer intent before Radix roving focus can consume the click.
                  onPointerDownCapture={(event) => {
                    if (event.button === 0) {
                      setDisplay('remaining')
                    }
                  }}
                >
                  {t('auto.components.status.bar.AccountSwitchList.left', 'Left')}
                </ToggleGroupItem>
              </DropdownMenuItem>
              <DropdownMenuItem
                asChild
                onSelect={(event) => {
                  event.preventDefault()
                  setDisplay('used')
                }}
              >
                <ToggleGroupItem
                  value="used"
                  onPointerDownCapture={(event) => {
                    if (event.button === 0) {
                      setDisplay('used')
                    }
                  }}
                >
                  {t('auto.components.status.bar.AccountSwitchList.used', 'Used')}
                </ToggleGroupItem>
              </DropdownMenuItem>
            </ToggleGroup>
          </div>
          <DropdownMenuLabel>
            {t('auto.components.status.bar.UsageOptionsMenu.statusBar', 'Status bar')}
          </DropdownMenuLabel>
          <div className="px-2 pt-0.5 pb-1">
            <ToggleGroup
              type="single"
              value={statusBarUsageMode}
              onValueChange={(value) => {
                if (value === 'compact' || value === 'verbose') {
                  onStatusBarUsageModeChange(value)
                }
              }}
              variant="segmented-card"
              size="sm"
            >
              <DropdownMenuItem
                asChild
                onSelect={(event) => {
                  event.preventDefault()
                  onStatusBarUsageModeChange('compact')
                }}
              >
                <ToggleGroupItem
                  value="compact"
                  onPointerDownCapture={(event) => {
                    if (event.button === 0) {
                      onStatusBarUsageModeChange('compact')
                    }
                  }}
                >
                  {t('auto.components.status.bar.UsageOptionsMenu.summary', 'Summary')}
                </ToggleGroupItem>
              </DropdownMenuItem>
              <DropdownMenuItem
                asChild
                onSelect={(event) => {
                  event.preventDefault()
                  onStatusBarUsageModeChange('verbose')
                }}
              >
                <ToggleGroupItem
                  value="verbose"
                  onPointerDownCapture={(event) => {
                    if (event.button === 0) {
                      onStatusBarUsageModeChange('verbose')
                    }
                  }}
                >
                  {t('auto.components.status.bar.UsageOptionsMenu.allLimits', 'All limits')}
                </ToggleGroupItem>
              </DropdownMenuItem>
            </ToggleGroup>
          </div>
          {agentItems && agentItems.length > 0 && onToggleAgent ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger data-usage-options-agents-trigger="">
                  <span className="flex flex-1 items-center justify-between gap-3">
                    <span>{t('auto.components.status.bar.UsageOptionsMenu.agents', 'Agents')}</span>
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {t(
                        'auto.components.status.bar.UsageOptionsMenu.agentsCount',
                        '{{shown}} of {{total}}',
                        { shown: shownAgents, total: agentItems.length }
                      )}
                    </span>
                  </span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent
                  {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
                  data-usage-options-menu=""
                  collisionPadding={COLLISION_PADDING}
                  scrollable
                  className="w-48"
                >
                  {agentItems.map((item) => (
                    <DropdownMenuCheckboxItem
                      key={item.id}
                      checked={item.checked}
                      onCheckedChange={() => onToggleAgent(item.id)}
                      onSelect={(event) => event.preventDefault()}
                    >
                      {item.icon}
                      {item.agentLabel}
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </>
          ) : null}
        </DropdownMenuContent>
      ) : null}
    </DropdownMenu>
  )
}
