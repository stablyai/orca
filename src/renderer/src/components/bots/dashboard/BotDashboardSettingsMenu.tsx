import { Settings } from 'lucide-react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { DashboardOpenModeControl } from '@/components/dashboard/settings/DashboardOpenModeControl'
import type { AgentDashboardMode } from '../../../../../shared/ui-chrome/ui-chrome-types'

/** The Bots board's settings: where it opens, as the Agent Dashboard's "Open as". */
export function BotDashboardSettingsMenu({
  onModeChanged,
  onOpenChange
}: {
  /** The host moves the board: the sheet hands off to the pop-out, the pop-out closes for the sheet. */
  onModeChanged: (mode: AgentDashboardMode) => void
  onOpenChange?: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const mode = useAppStoreKey('settings', (settings) => settings?.botDashboardMode ?? 'in-window')
  const updateSettings = appStoreActions.updateSettings
  const handleModeChange = (next: AgentDashboardMode): void => {
    if (next === mode) {
      return
    }
    // Saved first: the pop-out closes right after, and the next open reads the setting.
    void updateSettings({ botDashboardMode: next }).then(() => onModeChanged(next))
  }
  return (
    <DropdownMenu modal={false} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('botDashboard.settingsLabel', 'Bots board settings')}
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
        <DashboardOpenModeControl
          mode={mode}
          onChange={handleModeChange}
          ariaLabel={t('botDashboard.modeAriaLabel', 'Bots board open mode')}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
