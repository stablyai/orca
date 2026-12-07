import { Settings } from 'lucide-react'
import { useAppStore } from '@/store/index'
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
  onSwitchToPopout,
  onOpenChange
}: {
  onSwitchToPopout: () => void
  onOpenChange?: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const mode = useAppStore((s) => s.settings?.botDashboardMode ?? 'in-window')
  const updateSettings = useAppStore((s) => s.updateSettings)
  const handleModeChange = (next: AgentDashboardMode): void => {
    if (next === mode) {
      return
    }
    updateSettings({ botDashboardMode: next })
    if (next === 'popout') {
      onSwitchToPopout()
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
