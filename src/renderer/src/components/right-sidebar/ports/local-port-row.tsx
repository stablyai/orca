import React, { useCallback } from 'react'
import { Box, Copy, ExternalLink, Info, Plug, Server, Trash2 } from 'lucide-react'
import { usePortOpenBrowserTooltipLabel } from '@/lib/workspace-ports/workspace-port-browser-open'
import { addressForPort, copyAddressForPort } from '@/lib/workspace-ports/workspace-port-urls'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import type { WorkspacePort } from '../../../../../shared/workspace/ports/workspace-ports'
import { useTranslate } from '@/i18n/use-translate'
import { copyPortText } from './copy-port-text'

const LOCAL_PORT_MENU_CONTENT_CLASS =
  '!rounded-md !border-border/60 !bg-popover !text-popover-foreground !shadow-[0_10px_24px_rgba(0,0,0,0.18)] !backdrop-blur-none'
const LOCAL_PORT_MENU_ITEM_CLASS =
  'rounded-md focus:bg-accent focus:text-accent-foreground dark:focus:bg-accent'
const LOCAL_PORT_MENU_LABEL_CLASS = 'px-2 py-1 text-[11px] font-semibold text-muted-foreground'

export function LocalPortRow({
  port,
  onStop,
  onShowDetails,
  onOpenInBrowser,
  onForward
}: {
  port: WorkspacePort
  onStop: (port: WorkspacePort) => void
  onShowDetails: (port: WorkspacePort) => void
  /** Absent when this client has no route to the port's host. */
  onOpenInBrowser?: (port: WorkspacePort, event?: React.MouseEvent<HTMLButtonElement>) => void
  /** Present only when this client can forward the port over SSH and it isn't forwarded yet. */
  onForward?: (port: WorkspacePort) => void
}): React.JSX.Element {
  const t = useTranslate()
  const copyAddress = copyAddressForPort(port)
  const handleCopy = useCallback(() => {
    void copyPortText(copyAddress)
  }, [copyAddress])

  const handleOpenBrowser = useCallback(
    (event?: React.MouseEvent<HTMLButtonElement>) => {
      void onOpenInBrowser?.(port, event)
    },
    [onOpenInBrowser, port]
  )

  const handleCopyButtonClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      handleCopy()
      if (event.detail > 0) {
        event.currentTarget.blur()
      }
    },
    [handleCopy]
  )

  const handleOpenBrowserButtonClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      // Keyboard clicks have detail=0; only pointer clicks carry the system-browser modifier intent.
      handleOpenBrowser(event.detail > 0 ? event : undefined)
      if (event.detail > 0) {
        event.currentTarget.blur()
      }
    },
    [handleOpenBrowser]
  )

  const handleForwardButtonClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      onForward?.(port)
      if (event.detail > 0) {
        event.currentTarget.blur()
      }
    },
    [onForward, port]
  )

  const handleStopButtonClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      onStop(port)
      if (event.detail > 0) {
        event.currentTarget.blur()
      }
    },
    [onStop, port]
  )

  const processLabel =
    port.processName ??
    (port.pid
      ? `PID ${port.pid}`
      : t('auto.components.right.sidebar.PortsPanel.unknownProcess', 'Unknown process'))
  const address = addressForPort(port)
  const ownerLabel =
    port.kind === 'workspace'
      ? port.owner.displayName
      : port.kind === 'container'
        ? t(
            'auto.components.right.sidebar.PortsPanel.containerOrForwardedService',
            'Container or forwarded service'
          )
        : t('auto.components.right.sidebar.PortsPanel.unassigned', 'Unassigned')
  const openBrowserLabel = t(
    'auto.components.right.sidebar.PortsPanel.b22b128b2a',
    'Open in Browser'
  )
  const openBrowserTooltip = usePortOpenBrowserTooltipLabel(openBrowserLabel)
  const forwardLabel = t('auto.components.right.sidebar.PortsPanel.c9d106547a', 'Forward')
  const confidenceLabel =
    port.kind === 'workspace' ? (port.owner.confidence === 'cwd' ? 'cwd' : 'command') : null
  const canStopProcess =
    port.kind === 'workspace' && Boolean(port.pid) && port.processName !== 'Electron'

  return (
    <ContextMenu>
      <div className="group flex items-center gap-2 py-1 px-1 -mx-1 rounded hover:bg-accent/50 transition-colors">
        <ContextMenuTrigger asChild>
          <div
            className="flex min-w-0 flex-1 items-center gap-2 rounded focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            tabIndex={0}
            aria-label={t(
              'auto.components.right.sidebar.PortsPanel.5be4f7f727',
              'Port {{value0}} menu',
              { value0: port.port }
            )}
          >
            <div className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
              {port.kind === 'container' ? <Box size={13} /> : <Server size={13} />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="text-xs font-medium text-foreground">:{port.port}</span>
                <span className="truncate text-xs text-muted-foreground">{processLabel}</span>
              </div>
              <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="truncate">{address}</span>
              </div>
              <div className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground/70">
                <span className="truncate">{ownerLabel}</span>
                {confidenceLabel && (
                  <span className="shrink-0 text-muted-foreground/70">{confidenceLabel}</span>
                )}
              </div>
            </div>
          </div>
        </ContextMenuTrigger>
        <TooltipProvider>
          <div className="flex items-center gap-0.5 can-hover:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
            {onOpenInBrowser && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={handleOpenBrowserButtonClick}
                    aria-label={openBrowserLabel}
                  >
                    <ExternalLink size={13} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {openBrowserTooltip}
                </TooltipContent>
              </Tooltip>
            )}
            {onForward && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={handleForwardButtonClick}
                    aria-label={forwardLabel}
                  >
                    <Plug size={13} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {forwardLabel}
                </TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={handleCopyButtonClick}
                  aria-label={t(
                    'auto.components.right.sidebar.PortsPanel.fe2730d050',
                    'Copy {{value0}}',
                    { value0: copyAddress }
                  )}
                >
                  <Copy size={13} />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t('auto.components.right.sidebar.PortsPanel.1004af16ab', 'Copy {{value0}}', {
                  value0: copyAddress
                })}
              </TooltipContent>
            </Tooltip>
            {canStopProcess && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground hover:text-destructive"
                    onClick={handleStopButtonClick}
                    aria-label={t(
                      'auto.components.right.sidebar.PortsPanel.f9528da632',
                      'Stop Process'
                    )}
                  >
                    <Trash2 size={13} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {t('auto.components.right.sidebar.PortsPanel.f9528da632', 'Stop Process')}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </TooltipProvider>
      </div>
      <ContextMenuContent className={LOCAL_PORT_MENU_CONTENT_CLASS}>
        <ContextMenuLabel
          className={LOCAL_PORT_MENU_LABEL_CLASS}
        >{`:${port.port}`}</ContextMenuLabel>
        {onOpenInBrowser && (
          <ContextMenuItem
            className={LOCAL_PORT_MENU_ITEM_CLASS}
            onSelect={() => handleOpenBrowser()}
          >
            <ExternalLink size={13} />
            {openBrowserLabel}
          </ContextMenuItem>
        )}
        {onForward && (
          <ContextMenuItem className={LOCAL_PORT_MENU_ITEM_CLASS} onSelect={() => onForward(port)}>
            <Plug size={13} />
            {forwardLabel}
          </ContextMenuItem>
        )}
        <ContextMenuItem className={LOCAL_PORT_MENU_ITEM_CLASS} onSelect={handleCopy}>
          <Copy size={13} />
          {t('auto.components.right.sidebar.PortsPanel.792baeb7ed', 'Copy Address')}
        </ContextMenuItem>
        <ContextMenuItem
          className={LOCAL_PORT_MENU_ITEM_CLASS}
          onSelect={() => {
            void copyPortText(JSON.stringify(port, null, 2))
          }}
        >
          <Copy size={13} />
          {t('auto.components.right.sidebar.PortsPanel.bdac206faf', 'Copy Details')}
        </ContextMenuItem>
        <ContextMenuItem
          className={LOCAL_PORT_MENU_ITEM_CLASS}
          onSelect={() => onShowDetails(port)}
        >
          <Info size={13} />
          {t('auto.components.right.sidebar.PortsPanel.a223459512', 'Show Details')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          className={LOCAL_PORT_MENU_ITEM_CLASS}
          variant="destructive"
          disabled={!canStopProcess}
          onSelect={() => onStop(port)}
        >
          <Trash2 size={13} />
          {t('auto.components.right.sidebar.PortsPanel.f9528da632', 'Stop Process')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
