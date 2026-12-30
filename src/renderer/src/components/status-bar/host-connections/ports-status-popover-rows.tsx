import React, { useCallback } from 'react'
import { Check, Copy, ExternalLink, FolderOpen, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/class-names'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { copyPortText } from '@/components/right-sidebar/ports/copy-port-text'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { addressForPort, copyAddressForPort } from '@/lib/workspace-ports/workspace-port-urls'
import {
  canStopWorkspacePort,
  goToWorkspacePortOwner,
  killWorkspacePortForTarget,
  openWorkspacePortInBrowser,
  refreshWorkspacePortScanAfterStop
} from '@/lib/workspace-ports/workspace-port-actions'
import {
  resolvePortOpenInOrcaBrowser,
  usePortOpenBrowserTooltipLabel
} from '@/lib/workspace-ports/workspace-port-browser-open'
import type { WorkspacePortGroup } from '@/lib/workspace-ports/workspace-port-groups'
import { useLocalhostLabelRouteForPort } from '@/lib/workspace-ports/workspace-port-localhost-label-selector'
import { useAppStore } from '@/store/index'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkspacePort } from '../../../../../shared/workspace/ports/workspace-ports'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

function PortAction({
  label,
  hostLabel,
  tooltipLabel = label,
  onClick,
  disabled,
  children
}: {
  label: string
  hostLabel?: string
  tooltipLabel?: string
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  disabled?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const handleClick = (event: React.MouseEvent<HTMLButtonElement>): void => {
    onClick(event)
    if (event.detail > 0) {
      event.currentTarget.blur()
    }
  }

  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="size-5 text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:text-muted-foreground/35"
      aria-label={hostLabel ? `${label} · ${hostLabel}` : label}
      onClick={handleClick}
      disabled={disabled}
    >
      {children}
    </Button>
  )

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {disabled ? <span className="inline-flex">{button}</span> : button}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="z-[70]">
        {tooltipLabel}
      </TooltipContent>
    </Tooltip>
  )
}

/** One port row in the status-bar popover, with open/copy/stop actions on its owner host. */
export function PortRow({
  port,
  runtimeTarget,
  hostLabel
}: {
  port: WorkspacePort
  runtimeTarget: RuntimeClientTarget
  hostLabel?: string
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
      : t('auto.components.status.bar.ports.status.popover.rows.unknownProcess', 'Unknown process'))
  const canStop = canStopWorkspacePort(port)
  const openBrowserLabel = t(
    'auto.components.status.bar.ports.status.popover.rows.085f4f0334',
    'Open in Browser'
  )
  const openBrowserTooltip = usePortOpenBrowserTooltipLabel(openBrowserLabel)

  const handleOpen = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      recordFeatureInteraction('ports')
      const openInOrcaBrowser = resolvePortOpenInOrcaBrowser({
        settings: useAppStore.getState().settings,
        // Keyboard activation has no pointer modifier intent for the system-browser escape hatch.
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
              'auto.components.status.bar.ports.status.popover.rows.b854ec9ff5',
              'Failed to open browser'
            ),
            { description: result.reason }
          )
        }
      })
    },
    [
      createBrowserTab,
      localhostLabelRoute,
      port,
      recordFeatureInteraction,
      runtimeTarget,
      setRemoteBrowserPageHandle
    ]
  )

  const address = addressForPort(port)
  const copyAddress = copyAddressForPort(port)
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
            'auto.components.status.bar.ports.status.popover.rows.acdb6df590',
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
              'auto.components.status.bar.ports.status.popover.rows.e4a709548c',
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
    <div className="group/port grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/50">
      <span className="select-text font-mono text-[12px] font-semibold tabular-nums text-foreground">
        {port.port}
      </span>
      <div className="min-w-0 space-y-0.5">
        <div className="relative flex h-5 min-w-0 items-center">
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                tabIndex={0}
                className="block min-w-0 select-text truncate text-2xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {processLabel}
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {processLabel}
            </TooltipContent>
          </Tooltip>
          <div
            className={cn(
              'absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-md border border-border/40 bg-popover/95 px-0.5 shadow-xs transition-opacity group-hover/port:opacity-100 group-focus-within/port:opacity-100',
              copyStatus !== 'copied' && 'can-hover:opacity-0'
            )}
          >
            <PortAction
              hostLabel={hostLabel}
              label={openBrowserLabel}
              tooltipLabel={openBrowserTooltip}
              onClick={handleOpen}
            >
              <ExternalLink className="size-3" />
            </PortAction>
            <PortAction
              hostLabel={hostLabel}
              label={t(
                'auto.components.status.bar.ports.status.popover.rows.536d48a5dc',
                'Copy {{value0}}',
                { value0: copyAddress }
              )}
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
                t(
                  'auto.components.status.bar.ports.status.popover.rows.480d8f2347',
                  'Copied {{value0}}',
                  { value0: copyAddress }
                )}
            </span>
            <PortAction
              hostLabel={hostLabel}
              label={t(
                'auto.components.status.bar.ports.status.popover.rows.0e72c8d9fb',
                'Stop Process'
              )}
              disabled={!canStop}
              onClick={handleStop}
            >
              <Trash2 className="size-3" />
            </PortAction>
          </div>
        </div>
        <div className="select-text truncate text-3xs text-muted-foreground">
          {hostLabel ? `${hostLabel} · ` : null}
          {port.kind === 'workspace' ? address : port.kind}
        </div>
      </div>
    </div>
  )
}

export function WorkspaceGroupRows({
  group,
  hostLabel
}: {
  group: WorkspacePortGroup
  hostLabel?: string
}): React.JSX.Element {
  const t = useTranslate()
  const handleGoToWorkspace = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      if (!goToWorkspacePortOwner(group)) {
        toast.error(
          translate(
            'auto.components.status.bar.ports.status.popover.rows.f2b813345f',
            'Workspace unavailable'
          )
        )
      }
    },
    [group]
  )

  return (
    <section className="border-t border-border/40 first:border-t-0">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border/40 bg-popover px-3 py-2">
        <span className="min-w-0 truncate text-[12px] font-medium text-foreground">
          {group.displayName}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <PortAction
            hostLabel={hostLabel}
            label={t(
              'auto.components.status.bar.ports.status.popover.rows.a49ea79246',
              'Go to Worktree'
            )}
            onClick={handleGoToWorkspace}
            disabled={group.ports.length === 0}
          >
            <FolderOpen className="size-3" />
          </PortAction>
          <span className="font-mono text-[10px] text-muted-foreground/70">
            {group.ports.length}
          </span>
        </div>
      </div>
      <div className="px-1 pb-1">
        {group.ports.map((port) => (
          <PortRow
            key={port.id}
            port={port}
            runtimeTarget={group.runtimeTarget}
            hostLabel={hostLabel}
          />
        ))}
      </div>
    </section>
  )
}
