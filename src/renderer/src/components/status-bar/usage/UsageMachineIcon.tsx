import React from 'react'
import { HostRowIcon } from '@/components/host-picker/host-row-icon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { UsageMachineView } from './use-usage-host-options'

/** Names the machine whose usage the popover shows when it is not this computer. */
export function UsageMachineIcon({
  machine
}: {
  machine: UsageMachineView
}): React.JSX.Element | null {
  const t = useTranslate()
  const { shownHostId, shownLabel } = machine
  if (!shownHostId || !shownLabel || shownHostId === LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const text = t(
    'auto.components.status.bar.UsageRosterPanel.showingMachine',
    'Showing usage from {{machine}}',
    { machine: shownLabel }
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={text} className="flex shrink-0 items-center">
          <HostRowIcon hostId={shownHostId} />
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {text}
      </TooltipContent>
    </Tooltip>
  )
}
