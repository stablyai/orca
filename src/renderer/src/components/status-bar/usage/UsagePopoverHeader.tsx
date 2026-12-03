import React from 'react'
import { RefreshCw } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { SettingsSegmentedControl } from '@/components/settings/form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { UsageDisplayToggle } from './usage-meter'

/** Which hosts the usage popover lists: every paired host, or the one the focused workspace runs on. */
export type UsageHostView = 'all' | 'focused'

/** The usage popover's title row, view picker and density picker, shared by its views. */
export function UsagePopoverHeader({
  hostView,
  onHostViewChange,
  statusBarUsageMode,
  onStatusBarUsageModeChange,
  isRefreshing,
  onRefresh,
  actionsAvailable = true
}: {
  /** Absent when there are no paired hosts to choose between. */
  hostView?: UsageHostView
  onHostViewChange?: (view: UsageHostView) => void
  statusBarUsageMode: StatusBarUsageMode
  onStatusBarUsageModeChange: (mode: StatusBarUsageMode) => void
  isRefreshing: boolean
  onRefresh: () => void
  actionsAvailable?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="flex items-center justify-between gap-2 px-3.5 pb-2 pt-3">
        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <span className="text-[13px] font-semibold text-foreground">
            {t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
          </span>
          <span className="truncate text-[11px]">
            · {t('auto.components.status.bar.UsageRosterPanel.allAgents', 'all agents')}
          </span>
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault()
              onRefresh()
            }}
            disabled={!actionsAvailable}
            aria-label={t('auto.components.status.bar.StatusBar.3325d996cb', 'Refresh rate limits')}
            className="size-5 justify-center p-0"
          >
            <RefreshCw size={12} className={isRefreshing ? 'animate-spin' : ''} />
          </DropdownMenuItem>
        </div>
        <UsageDisplayToggle asMenuItem />
      </div>
      {/* Keep the density picker in the popover so both usage modes are discoverable. */}
      <div className="flex gap-2 px-3.5 pb-2.5">
        {hostView && onHostViewChange ? (
          <div className="min-w-0 flex-1">
            <SettingsSegmentedControl<UsageHostView>
              value={hostView}
              onChange={onHostViewChange}
              ariaLabel={t('usage.hostView.aria', 'Hosts shown')}
              size="sm"
              equalWidth
              options={[
                {
                  value: 'all',
                  label: t('usage.hostView.all', 'All hosts'),
                  tooltip: t('usage.hostView.allTooltip', 'This computer and every paired host')
                },
                {
                  value: 'focused',
                  label: t('usage.hostView.focused', 'Focused host'),
                  tooltip: t(
                    'usage.hostView.focusedTooltip',
                    'The host the focused workspace runs on'
                  )
                }
              ]}
            />
          </div>
        ) : null}
        <div className="min-w-0 flex-1">
          <SettingsSegmentedControl<StatusBarUsageMode>
            value={statusBarUsageMode}
            onChange={onStatusBarUsageModeChange}
            ariaLabel={t(
              'auto.components.status.bar.UsageRosterPanel.footerDetailAria',
              'Usage footer detail'
            )}
            size="sm"
            equalWidth
            options={[
              {
                value: 'verbose',
                label: t('auto.components.status.bar.UsageRosterPanel.detailed', 'Detailed'),
                tooltip: t(
                  'auto.components.status.bar.UsageRosterPanel.detailedTooltip',
                  'Full usage with bars, labels, and percentages'
                )
              },
              {
                value: 'compact',
                label: t('auto.components.status.bar.UsageRosterPanel.compact', 'Compact'),
                tooltip: t(
                  'auto.components.status.bar.UsageRosterPanel.compactTooltip',
                  'Condensed usage: one summary per provider'
                )
              }
            ]}
          />
        </div>
      </div>
    </>
  )
}
