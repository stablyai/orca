import React from 'react'
import { PowerOff } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openWslHostsExperimentalSetting } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { getWslHostsTurnedOffLabel } from '../../host-admission/wsl/wsl-host-row-status'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from './header-event-guards'

/** Explains an empty header for a project whose WSL host isn't connected at launch while the setting is off. */
export function RepoWslHostsTurnedOffIndicator(): React.JSX.Element {
  const t = useTranslate()
  const title = getWslHostsTurnedOffLabel(t)
  const openSettingsLabel = t(
    'auto.components.sidebar.RepoScanUnavailableIndicator.wslHostsOffOpenSettings',
    'Open settings'
  )
  return (
    <TooltipProvider disableHoverableContent={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-repo-header-action=""
            data-repo-wsl-hosts-turned-off=""
            className="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground"
            aria-label={`${title}. ${openSettingsLabel}`}
            onKeyDown={stopRepoHeaderKeyboardToggle}
            onPointerDown={handleRepoHeaderActionPointerDown}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              openWslHostsExperimentalSetting()
            }}
          >
            <PowerOff className="size-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6} className="max-w-72">
          <div className="space-y-1">
            <div className="font-medium">{title}</div>
            <div className="text-muted-foreground">
              {t(
                'auto.components.sidebar.RepoScanUnavailableIndicator.wslHostsOffHint',
                "Orca doesn't connect this host at launch while they're off. Connect it, or turn WSL hosts back on."
              )}
            </div>
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
