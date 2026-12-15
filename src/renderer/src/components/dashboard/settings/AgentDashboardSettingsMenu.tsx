import { Settings } from 'lucide-react'
import { useTransition } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SettingsSegmentedControl } from '../../settings/form-controls/SettingsFormControls'
import { Switch } from '@/components/ui/switch'
import type { AgentDashboardMode } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { useTranslate } from '@/i18n/use-translate'
import type { DashboardCardBot } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { dashboardBotLabeler } from '../board/agent-dashboard-filter-options'
import { canOpenAgentDashboardPopout } from './agent-dashboard-open-mode'
import { appStoreActions } from '@/store/actions'

function HiddenBotSettings({ bots }: { bots: DashboardCardBot[] }): React.JSX.Element {
  const t = useTranslate()
  const settingsLoaded = useAppStoreKey('settings', (settings) => settings !== null)
  const hidden = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalAgentDashboardHiddenBotKeys
  )
  const [saving, startTransition] = useTransition()
  const label = dashboardBotLabeler(bots)
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel variant="title">
        {t('dashboardPopout.settings.hideBots', 'Hide selected bots')}
      </DropdownMenuLabel>
      <p className="px-2.5 pt-0.5 pb-1 text-2xs leading-4 text-muted-foreground">
        {t(
          'dashboardPopout.settings.hideBotsCopy',
          'Hide their chats and workers from the board and sidebar counts. Filter by a bot to see its activity temporarily.'
        )}
      </p>
      {bots.map((bot) => (
        <DropdownMenuCheckboxItem
          key={bot.key}
          checked={hidden?.includes(bot.key) ?? false}
          disabled={!settingsLoaded || saving}
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={(checked) => {
            startTransition(() =>
              window.api.settings
                .setDashboardBotHidden({ key: bot.key, hidden: checked === true })
                .catch((error) =>
                  console.error('Failed to update dashboard Bot preference:', error)
                )
            )
          }}
        >
          <span className="min-w-0 wrap-anywhere whitespace-normal">{label(bot)}</span>
        </DropdownMenuCheckboxItem>
      ))}
    </>
  )
}

type AgentDashboardSettingsMenuProps = {
  bots?: DashboardCardBot[]
  /** Hand off to the pop-out after switching modes; omitted by the pop-out itself, which hides the mode picker. */
  onSwitchToPopout?: () => void
  /** Let the host reserve the next outside click for menu dismissal, matching the workspace board. */
  onOpenChange?: (open: boolean) => void
}

/** Board settings shared by the in-window drawer and the pop-out, whose store syncs settings with main. */
export function AgentDashboardSettingsMenu({
  bots,
  onSwitchToPopout,
  onOpenChange
}: AgentDashboardSettingsMenuProps): React.JSX.Element {
  const t = useTranslate()
  const mode = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalAgentDashboardMode ?? 'in-window'
  )
  const showIdle = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalAgentDashboardShowIdle === true
  )
  const updateSettings = appStoreActions.updateSettings

  const handleModeChange = (next: AgentDashboardMode): void => {
    if (next === mode) {
      return
    }
    updateSettings({ experimentalAgentDashboardMode: next })
    if (next === 'popout') {
      onSwitchToPopout?.()
    }
  }

  return (
    <DropdownMenu modal={false} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('dashboardPopout.settingsLabel', 'Agent Dashboard settings')}
              className="text-muted-foreground"
            >
              <Settings className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {t('dashboardPopout.settingsTooltip', 'Board settings')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" sideOffset={8} collisionPadding={8} className="w-72 p-2">
        {onSwitchToPopout && canOpenAgentDashboardPopout() ? (
          <>
            <div className="flex items-start justify-between gap-3 rounded-md px-1.5 py-1.5">
              <span className="min-w-0 space-y-0.5">
                <span className="block text-[12px] font-medium leading-4 text-foreground">
                  {t(
                    'auto.components.settings.ExperimentalPane.agentDashboard.modeLabel',
                    'Open as'
                  )}
                </span>
                <span className="block text-[11px] leading-4 text-muted-foreground">
                  {t(
                    'auto.components.settings.ExperimentalPane.agentDashboard.modeCopy',
                    'Show the dashboard as an in-window board beside the sidebar or a separate pop-out window.'
                  )}
                </span>
              </span>
            </div>
            <div className="px-1.5 pb-1">
              <SettingsSegmentedControl
                value={mode}
                onChange={handleModeChange}
                ariaLabel={t(
                  'auto.components.settings.ExperimentalPane.agentDashboard.modeAriaLabel',
                  'Agent Dashboard open mode'
                )}
                size="sm"
                equalWidth
                options={[
                  {
                    value: 'in-window',
                    label: t(
                      'auto.components.settings.ExperimentalPane.agentDashboard.modeInWindow',
                      'In-window'
                    )
                  },
                  {
                    value: 'popout',
                    label: t(
                      'auto.components.settings.ExperimentalPane.agentDashboard.modePopout',
                      'Pop-out'
                    )
                  }
                ]}
              />
            </div>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <div className="flex items-start justify-between gap-3 rounded-md px-1.5 py-1.5">
          <span className="min-w-0 space-y-0.5">
            <span className="block text-[12px] font-medium leading-4 text-foreground">
              {t('dashboardPopout.settings.showIdle', 'Show idle agents')}
            </span>
            <span className="block text-[11px] leading-4 text-muted-foreground">
              {t(
                'dashboardPopout.settings.showIdleCopy',
                'Include agents that have gone quiet for 30 minutes without reporting completion. Hidden by default.'
              )}
            </span>
          </span>
          <Switch
            checked={showIdle}
            onCheckedChange={() => {
              void updateSettings({
                experimentalAgentDashboardShowIdle: !showIdle
              })
            }}
            aria-label={t('dashboardPopout.settings.showIdle', 'Show idle agents')}
          />
        </div>
        {bots?.length ? <HiddenBotSettings bots={bots} /> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
