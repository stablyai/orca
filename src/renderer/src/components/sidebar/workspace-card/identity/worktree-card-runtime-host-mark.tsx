import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import React from 'react'
import { Server, ServerOff } from 'lucide-react'

import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  isNeverAskedRuntimeHostEntry,
  runtimeHostMarkState,
  type RuntimeHostMarkState
} from '@/runtime/hosts/connections/runtime-host-mark-state'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import type { WslHostConnectionState } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  useRuntimeHostConfirmedConnected,
  useRuntimeHostStatusSelector
} from '@/store/slices/runtime-status/views/use-runtime-status-view'

/** The mark's state: `disconnected` is the card's own verdict; #54432 splits off a never-dialed host. */
function useRuntimeHostMarkState(
  environmentId: string | null,
  disconnected: boolean
): RuntimeHostMarkState {
  const neverAsked = useRuntimeHostStatusSelector(
    disconnected ? environmentId : null,
    isNeverAskedRuntimeHostEntry
  )
  // WSL hosts only: SSH and paired servers keep their marks. Undefined: not on a WSL host.
  const wslState = useAppStoreFieldsWhen(
    Boolean(environmentId),
    ['runtimeEnvironments', 'wslHostStatuses'],
    ({ runtimeEnvironments, wslHostStatuses }): WslHostConnectionState | 'none' | undefined => {
      // Keyed lookup; the WSL gate keeps a host whose WSL link is hidden by a conflict on its own mark.
      const environment = environmentId
        ? runtimeEnvironmentById(runtimeEnvironments, environmentId)
        : undefined
      return environment && isWslHostRuntimeEnvironment(environment)
        ? (wslHostStatuses[environment.id]?.state ?? 'none')
        : undefined
    },
    undefined
  )
  return runtimeHostMarkState(
    disconnected ? 'disconnected' : 'connected',
    neverAsked,
    wslState === undefined ? null : { state: wslState === 'none' ? undefined : wslState }
  )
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
    case 'not-connected':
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
    case 'distro-stopped':
      return hostName
        ? t(
            'auto.components.sidebar.WorktreeCard.runtimeHostDistroStoppedNamed',
            '{{hostName}}’s distro is stopped. Start it to connect.',
            { hostName }
          )
        : t(
            'auto.components.sidebar.WorktreeCard.runtimeHostDistroStopped',
            'Distro stopped. Start it to connect.'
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
  hostLabel,
  hideWhenConnected = false,
  narrowWhenConnected = false
}: {
  hostId: ExecutionHostId | null
  disconnected: boolean
  hostLabel: string | null
  hideWhenConnected?: boolean
  /** Show a confirmed connection only where a narrow card drops its host chip. */
  narrowWhenConnected?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const host = hostId ? parseExecutionHostId(hostId) : null
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const state = useRuntimeHostMarkState(environmentId, disconnected)
  // The mark state folds checking, reconnecting and unavailable into 'connected'; only a confirmed connection is quieted.
  const confirmedConnected = useRuntimeHostConfirmedConnected(
    hideWhenConnected || narrowWhenConnected ? environmentId : null
  )
  const quietable = state === 'connected' && confirmedConnected
  if (hideWhenConnected && quietable) {
    return null
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            'shrink-0 inline-flex items-center',
            narrowWhenConnected && quietable && 'hidden @max-[260px]/card-body:inline-flex'
          )}
          data-runtime-host-mark={state}
        >
          {/* This surface shows runtime state passively; reconnect controls belong to host management. */}
          {state === 'disconnected' ? (
            <ServerOff className="size-3 text-destructive" />
          ) : state === 'not-connected' || state === 'distro-stopped' ? (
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
