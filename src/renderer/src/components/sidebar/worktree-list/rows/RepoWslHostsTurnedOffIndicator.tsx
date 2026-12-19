import React from 'react'
import { PowerOff } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import { getWslHostsTurnedOffLabel } from '../../host-admission/wsl/wsl-host-row-status'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from './header-event-guards'

/** Explains an empty header for a project whose WSL host isn't connected at launch while the
 *  setting is off; a click is the user's Connect, the only thing that connects it then. */
export function RepoWslHostsTurnedOffIndicator({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element {
  const t = useTranslate()
  const title = getWslHostsTurnedOffLabel(t)
  const connectLabel = t(
    'auto.components.sidebar.RepoScanUnavailableIndicator.wslHostsOffConnect',
    'Connect'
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
            aria-label={`${title}. ${connectLabel}`}
            onKeyDown={stopRepoHeaderKeyboardToggle}
            onPointerDown={handleRepoHeaderActionPointerDown}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              void startWslHostAndReloadProjects(environmentId)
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
                'auto.components.sidebar.RepoScanUnavailableIndicator.wslHostsOffConnectHint',
                "While they're off, Quibo connects this host only when you ask. Click to connect it; this starts its distro if it's stopped."
              )}
            </div>
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
