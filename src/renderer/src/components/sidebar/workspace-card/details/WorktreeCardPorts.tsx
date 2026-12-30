import React, { useCallback } from 'react'
import { Plug, Check, ChevronRight, Copy, ExternalLink, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { copyPortText } from '@/components/right-sidebar/ports/copy-port-text'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  canStopWorkspacePort,
  killWorkspacePortForTarget,
  openWorkspacePortInBrowser,
  refreshWorkspacePortScanAfterStop
} from '@/lib/workspace-ports/workspace-port-actions'
import {
  resolvePortOpenInOrcaBrowser,
  usePortOpenBrowserTooltipLabel
} from '@/lib/workspace-ports/workspace-port-browser-open'
import { useLocalhostLabelRouteForPort } from '@/lib/workspace-ports/workspace-port-localhost-label-selector'
import { addressForPort, copyAddressForPort } from '@/lib/workspace-ports/workspace-port-urls'
import type { WorkspacePort } from '../../../../../../shared/workspace/ports/workspace-ports'
import { DetailHeader } from '../metadata/WorktreeCardMetadataControls'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from './WorktreeCardDetailSection'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type WorktreeCardPortsProps = {
  ports: WorkspacePort[]
}

export function WorktreeCardPortsTrigger({
  ports
}: WorktreeCardPortsProps): React.JSX.Element | null {
  const t = useTranslate()
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  if (ports.length === 0) {
    return null
  }

  return (
    <button
      type="button"
      className="inline-flex size-3.5 shrink-0 items-center justify-center rounded text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
      aria-label={t('auto.components.sidebar.WorktreeCardPorts.livePorts', '{{count}} live ports', {
        count: ports.length,
        defaultValue_one: '{{count}} live port'
      })}
      onClick={(event) => {
        event.stopPropagation()
        recordFeatureInteraction('ports')
      }}
    >
      <Plug className="size-3.5 opacity-70 forced-colors:opacity-100" />
    </button>
  )
}

function PortAction({
  label,
  tooltipLabel = label,
  disabled = false,
  onClick,
  children
}: {
  label: string
  tooltipLabel?: string
  disabled?: boolean
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  children: React.ReactNode
}): React.JSX.Element {
  const handleClick = (event: React.MouseEvent<HTMLButtonElement>): void => {
    onClick(event)
    if (event.detail > 0) {
      event.currentTarget.blur()
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={disabled}
          className="size-5 text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:text-muted-foreground/35"
          aria-label={label}
          onClick={handleClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {tooltipLabel}
      </TooltipContent>
    </Tooltip>
  )
}

function WorktreePortRow({
  port,
  runtimeTarget
}: {
  port: WorkspacePort
  runtimeTarget: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const localhostLabelRoute = useLocalhostLabelRouteForPort(port)

  const createBrowserTab = appStoreActions.createBrowserTab
  const setRemoteBrowserPageHandle = appStoreActions.setRemoteBrowserPageHandle
  const replaceWorkspacePortScans = appStoreActions.replaceWorkspacePortScans
  const setWorkspacePortScanRefreshing = appStoreActions.setWorkspacePortScanRefreshing
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const processLabel =
    port.processName ??
    (port.pid
      ? `PID ${port.pid}`
      : t('auto.components.sidebar.WorktreeCardPorts.unknownProcess', 'Unknown process'))
  const address = addressForPort(port)
  const copyAddress = copyAddressForPort(port)
  const canStop = canStopWorkspacePort(port)
  const openBrowserLabel = t(
    'auto.components.sidebar.WorktreeCardPorts.33bc7d7495',
    'Open in Browser'
  )
  const openBrowserTooltip = usePortOpenBrowserTooltipLabel(openBrowserLabel)

  const handleOpen = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      recordFeatureInteraction('ports')
      const openInOrcaBrowser = resolvePortOpenInOrcaBrowser({
        settings: useAppStore.getState().settings,
        // Only pointer clicks carry system-browser modifier intent; keyboard activation has detail zero.
        event: event.detail > 0 ? event : null,
        isMac: navigator.userAgent.includes('Mac')
      })
      void openWorkspacePortInBrowser({
        port,
        runtimeTarget,
        createBrowserTab,
        setRemoteBrowserPageHandle,
        openInOrcaBrowser,
        localhostLabelRoute
      }).then((result) => {
        if (!result.ok) {
          toast.error(
            translate(
              'auto.components.sidebar.WorktreeCardPorts.d1113f4660',
              'Failed to open browser'
            ),
            { description: result.reason }
          )
        }
      })
    },
    [
      createBrowserTab,
      port,
      localhostLabelRoute,
      recordFeatureInteraction,
      runtimeTarget,
      setRemoteBrowserPageHandle
    ]
  )

  const { copyText, status: copyStatus } = useClipboardTextCopyFeedback(copyAddress, {
    writeText: copyPortText
  })
  const handleCopy = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    recordFeatureInteraction('ports')
    void copyText()
  }

  const handleStop = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      if (!canStopWorkspacePort(port)) {
        return
      }
      recordFeatureInteraction('ports')
      const run = async (): Promise<void> => {
        const result = await killWorkspacePortForTarget(runtimeTarget, {
          repoId: port.owner.repoId,
          pid: port.pid,
          port: port.port
        })
        if (!result.ok) {
          toast.error(result.reason)
          return
        }
        toast.success(
          translate(
            'auto.components.sidebar.WorktreeCardPorts.5d1a5d51bb',
            'Stopped process on {{value0}}',
            { value0: port.port }
          )
        )
        const refreshResult = await refreshWorkspacePortScanAfterStop({
          runtimeTarget,
          replaceWorkspacePortScans,
          getWorkspacePortScansByKey: () => useAppStore.getState().workspacePortScansByKey,
          setWorkspacePortScanRefreshing
        })
        if (!refreshResult.ok) {
          toast.error(
            translate(
              'auto.components.sidebar.WorktreeCardPorts.9950fe2d20',
              'Failed to refresh ports'
            ),
            {
              description: refreshResult.reason
            }
          )
        }
      }
      void run()
    },
    [
      port,
      recordFeatureInteraction,
      runtimeTarget,
      replaceWorkspacePortScans,
      setWorkspacePortScanRefreshing
    ]
  )

  return (
    <div
      data-worktree-detail-row=""
      className="col-span-full -ms-1.5 grid min-w-0 grid-cols-subgrid items-center rounded-md px-1.5 py-0.5 text-2xs hover:bg-accent/50"
    >
      <span className="select-text font-mono font-semibold tabular-nums text-foreground">
        {port.port}
      </span>
      <div className="relative col-span-3 grid h-5 min-w-0 grid-cols-subgrid items-center">
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              data-worktree-port-address=""
              className="col-span-full grid min-w-0 select-text grid-cols-subgrid items-baseline overflow-hidden pe-18 text-muted-foreground"
            >
              <span className="min-w-0 truncate">{processLabel}</span>
              <span className="text-muted-foreground/45">-</span>
              <span className="flex min-w-0 items-center tabular-nums text-muted-foreground/70">
                <span className="truncate">{address}</span>
                {copyStatus === 'copied' && (
                  <Check
                    aria-hidden
                    data-worktree-port-feedback=""
                    className="h-3 w-0 shrink-0 text-status-success"
                  />
                )}
              </span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            <span className="flex items-center gap-1.5">
              <span>{processLabel}</span>
              <span className="text-muted-foreground/60">-</span>
              <span>{address}</span>
            </span>
          </TooltipContent>
        </Tooltip>
        <div
          data-worktree-detail-actions="row"
          className="absolute inset-y-0 end-0 flex items-center gap-0.5 rounded-md border border-border/40 bg-popover/95 px-0.5 shadow-xs"
        >
          <PortAction
            label={openBrowserLabel}
            tooltipLabel={openBrowserTooltip}
            onClick={handleOpen}
          >
            <ExternalLink className="size-3" />
          </PortAction>
          <PortAction
            label={t('auto.components.sidebar.WorktreeCardPorts.c8067a829a', 'Copy {{value0}}', {
              value0: copyAddress
            })}
            onClick={handleCopy}
          >
            {copyStatus === 'copied' ? (
              <Check className="size-3 text-status-success" />
            ) : (
              <Copy className="size-3" />
            )}
          </PortAction>
          <span role="status" className="sr-only">
            {copyStatus === 'copied' &&
              t('auto.components.sidebar.WorktreeCardPorts.c89f290e25', 'Copied {{value0}}', {
                value0: copyAddress
              })}
          </span>
          <PortAction
            label={t('auto.components.sidebar.WorktreeCardPorts.2f854442ff', 'Stop Process')}
            disabled={!canStop}
            onClick={handleStop}
          >
            <Trash2 className="size-3" />
          </PortAction>
        </div>
      </div>
    </div>
  )
}

export function WorktreeCardPortsDetails({
  ports,
  runtimeTarget,
  collapsible = false
}: WorktreeCardPortsProps & {
  runtimeTarget: RuntimeClientTarget | null
  /** Starts as one line with the count and opens on click. */
  collapsible?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!runtimeTarget || ports.length === 0) {
    return null
  }

  const label = t('auto.components.sidebar.WorktreeCardPorts.3240f320d7', 'Live ports')
  const rows = (
    <WorktreeCardDetailSectionContent className="grid grid-cols-[2.75rem_fit-content(min(6rem,100%-12rem))_max-content_minmax(0,1fr)] gap-x-1 gap-y-0.5">
      {ports.map((port) => (
        <WorktreePortRow key={port.id} port={port} runtimeTarget={runtimeTarget} />
      ))}
    </WorktreeCardDetailSectionContent>
  )

  if (collapsible) {
    return (
      <Collapsible asChild>
        <WorktreeCardDetailSection>
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="group flex min-h-5 max-w-full items-center gap-2 rounded-md text-2xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <span
                className="inline-flex size-3.5 shrink-0 items-center justify-center"
                aria-hidden
              >
                <ChevronRight className="size-3 group-data-[state=open]:rotate-90" />
              </span>
              <span className="truncate tabular-nums">
                {label} · {ports.length}
              </span>
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>{rows}</CollapsibleContent>
        </WorktreeCardDetailSection>
      </Collapsible>
    )
  }

  return (
    <WorktreeCardDetailSection>
      <DetailHeader icon={<Plug className="size-3" />} label={label} count={ports.length} />
      {rows}
    </WorktreeCardDetailSection>
  )
}
