import React, { useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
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

const SEGMENT_GROUP_CLASS = 'h-6 w-full justify-stretch'
const SEGMENT_ITEM_CLASS =
  'h-6 grow basis-0 px-1 text-[10px] data-[state=on]:bg-foreground/10 data-[state=on]:font-semibold data-[state=on]:text-foreground'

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
              variant="outline"
              size="sm"
              className={SEGMENT_GROUP_CLASS}
            >
              <ToggleGroupItem
                value="remaining"
                // Capture pointer intent before Radix roving focus can consume the click without changing ToggleGroup value.
                onPointerDownCapture={() => setDisplay('remaining')}
                className={SEGMENT_ITEM_CLASS}
              >
                {t('auto.components.status.bar.AccountSwitchList.left', 'Left')}
              </ToggleGroupItem>
              <ToggleGroupItem
                value="used"
                onPointerDownCapture={() => setDisplay('used')}
                className={SEGMENT_ITEM_CLASS}
              >
                {t('auto.components.status.bar.AccountSwitchList.used', 'Used')}
              </ToggleGroupItem>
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
              variant="outline"
              size="sm"
              className={SEGMENT_GROUP_CLASS}
            >
              <ToggleGroupItem
                value="compact"
                onPointerDownCapture={() => onStatusBarUsageModeChange('compact')}
                className={SEGMENT_ITEM_CLASS}
              >
                {t('auto.components.status.bar.UsageOptionsMenu.summary', 'Summary')}
              </ToggleGroupItem>
              <ToggleGroupItem
                value="verbose"
                onPointerDownCapture={() => onStatusBarUsageModeChange('verbose')}
                className={SEGMENT_ITEM_CLASS}
              >
                {t('auto.components.status.bar.UsageOptionsMenu.allLimits', 'All limits')}
              </ToggleGroupItem>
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
