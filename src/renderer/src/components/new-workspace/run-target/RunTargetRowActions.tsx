import React from 'react'
import { AlertTriangle, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { HostRowIcon } from '../../host-picker/host-row-icon'

/** Glyph for a host that can't run yet: connecting, broken, or merely dormant. */
export function NeedsSetupHostIcon({
  hostId,
  connecting,
  attention
}: {
  hostId: ExecutionHostId
  connecting: boolean
  attention: boolean
}): React.JSX.Element {
  if (connecting) {
    return <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
  }
  if (attention) {
    return <AlertTriangle className="size-3.5 shrink-0 text-muted-foreground" />
  }
  return <HostRowIcon hostId={hostId} />
}

export function ConnectHostButton({
  connecting,
  onConnect
}: {
  connecting: boolean
  onConnect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      variant="ghost-muted"
      size="xs-compact"
      disabled={connecting}
      className="ml-1 -my-[2px] shrink-0 self-center"
      onMouseDown={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        // Keep the picker open so connection progress and resolved host state remain visible.
        onConnect()
      }}
    >
      {connecting ? (
        <>
          <LoaderCircle className="size-3 animate-spin" />
          {t('auto.components.NewWorkspaceComposerCard.connectingHost', 'Connecting…')}
        </>
      ) : (
        t('auto.components.NewWorkspaceComposerCard.connectHost', 'Connect')
      )}
    </Button>
  )
}

export function InstallButton({ onInstall }: { onInstall: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      variant="outline"
      size="xs-compact"
      className="ml-auto -my-[2px] shrink-0 self-center"
      onClick={(event) => {
        event.stopPropagation()
        onInstall()
      }}
    >
      {t('containerHost.install', 'Install')}
    </Button>
  )
}

export function SetLocationButton({
  hostLabel,
  onSetLocation
}: {
  hostLabel: string
  onSetLocation: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.NewWorkspaceComposerCard.setLocation', 'Set project location')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs-compact"
          className="ml-auto -my-[2px] shrink-0 self-center"
          aria-label={t(
            'auto.components.NewWorkspaceComposerCard.setLocationOnHost',
            'Set project location on {{host}}',
            { host: hostLabel }
          )}
          onMouseDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onSetLocation()
          }}
        >
          {label}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {t(
          'auto.components.NewWorkspaceComposerCard.setLocationTooltip',
          'Choose a folder or clone this project onto {{host}}.',
          { host: hostLabel }
        )}
      </TooltipContent>
    </Tooltip>
  )
}
