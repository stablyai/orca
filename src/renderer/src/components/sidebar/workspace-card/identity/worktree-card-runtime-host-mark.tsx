import React from 'react'
import { Server, ServerOff } from 'lucide-react'

import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  isNeverAttemptedRuntimeHostEntry,
  runtimeHostMarkState,
  type RuntimeHostMarkState
} from '@/runtime/hosts/connections/runtime-host-mark-state'
import { useAppStore } from '@/store/index'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'

/** The mark's state: `disconnected` is the card's own verdict; #54432 splits off a never-dialed host. */
function useRuntimeHostMarkState(
  environmentId: string | null,
  disconnected: boolean
): RuntimeHostMarkState {
  const neverAttempted = useRuntimeHostStatusSelector(
    disconnected ? environmentId : null,
    isNeverAttemptedRuntimeHostEntry
  )
  const wslState = useAppStore((s) =>
    disconnected && environmentId ? s.wslHostStatuses[environmentId]?.state : undefined
  )
  return disconnected ? runtimeHostMarkState('disconnected', neverAttempted, wslState) : 'connected'
}

function markTooltip(state: RuntimeHostMarkState, hostLabel: string | null, t: Translate): string {
  const hostName = hostLabel ?? undefined
  switch (state) {
    case 'disconnected':
      return hostName
        ? t(
            'auto.components.sidebar.WorktreeCard.runtimeHostDisconnectedNamed',
            '{{hostName}} disconnected',
            { hostName }
          )
        : t('auto.components.sidebar.WorktreeCard.runtimeHostDisconnected', 'Server disconnected')
    case 'not-attempted':
      return hostName
        ? t(
            'auto.components.sidebar.WorktreeCard.runtimeHostNotConnectedNamed',
            '{{hostName}} not connected yet. Open this workspace to connect.',
            { hostName }
          )
        : t(
            'auto.components.sidebar.WorktreeCard.runtimeHostNotConnected',
            'Not connected yet. Open this workspace to connect.'
          )
    case 'connecting':
      return hostName
        ? t(
            'auto.components.sidebar.WorktreeCard.runtimeHostConnectingNamed',
            'Connecting to {{hostName}}…',
            { hostName }
          )
        : t('auto.components.sidebar.WorktreeCard.runtimeHostConnecting', 'Connecting…')
    case 'connected':
      return hostName
        ? t(
            'auto.components.sidebar.WorktreeCard.runtimeHostProjectNamed',
            'Project on {{hostName}}',
            {
              hostName
            }
          )
        : t('auto.components.sidebar.WorktreeCard.runtimeHostProject', 'Project on Orca server')
  }
}

export function WorktreeCardRuntimeHostMark({
  hostId,
  disconnected,
  hostLabel
}: {
  hostId: ExecutionHostId | null
  disconnected: boolean
  hostLabel: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const host = hostId ? parseExecutionHostId(hostId) : null
  const state = useRuntimeHostMarkState(
    host?.kind === 'runtime' ? host.environmentId : null,
    disconnected
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="shrink-0 inline-flex items-center" data-runtime-host-mark={state}>
          {/* This surface shows runtime state passively; reconnect controls belong to host management. */}
          {state === 'disconnected' ? (
            <ServerOff className="size-3 text-destructive" />
          ) : state === 'not-attempted' ? (
            <ServerOff className="size-3 text-muted-foreground" />
          ) : state === 'connecting' ? (
            <LoadingSpinner className="size-3" />
          ) : (
            <Server className="size-3 text-muted-foreground" />
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {markTooltip(state, hostLabel, t)}
      </TooltipContent>
    </Tooltip>
  )
}
