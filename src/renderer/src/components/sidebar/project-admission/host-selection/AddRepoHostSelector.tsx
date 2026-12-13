import { useId, useMemo, useState } from 'react'
import { Check, ChevronRight, ChevronsUpDown, Loader2, Plus, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { FilePathCursorTooltip } from '@/components/file-actions/file-path-cursor-tooltip'
import { COMBOBOX_MENU_ROW } from '@/components/new-workspace/type-ahead/type-ahead-combobox-styles'
import { openManageHostsSettings } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { useBoundedHostRows } from '../../../host-picker/use-bounded-host-rows'
import { HostListOverflowNote } from '../../../host-picker/HostListOverflowNote'
import { searchHostsLabel } from '../../../host-picker/host-picker-copy'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'

import {
  type SidebarHostOption,
  getSidebarHostHealthLabel,
  sidebarHostDisplayLabel,
  shouldShowHostScopeControls
} from '../../worktree-list/controls/sidebar-host-options'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { canConnectAddRepoHost, canSelectAddRepoHost } from './add-repo-host-availability'
import { getAddRepoHostStatusDetail } from './add-repo-host-status-detail'

export { getAddRepoHostStatusDetail }

type AddRepoHostSelectorProps = {
  hosts: SidebarHostOption[]
  selectedHostId: ExecutionHostId | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelectHost: (hostId: ExecutionHostId) => void
  onConnectHost?: (hostId: ExecutionHostId) => void
  onAddSshHost?: () => void
  onAddRemoteServer?: () => void
  /** Present only where WSL hosts are available and turned on. */
  onAddWslHost?: () => void
  /** Serve-only: why "Add WSL distro" is missing from the add-host menu. */
  wslHostsPausedNote?: string
  /** Opens Remote Orca servers → WSL distros as hosts, for a WSL host listed while that is off. */
  onOpenWslHostsSetting?: () => void
  onManageHosts?: () => void
}

export function AddRepoHostSelector({
  hosts,
  selectedHostId,
  open,
  onOpenChange,
  onSelectHost,
  onConnectHost,
  onAddSshHost,
  onAddRemoteServer,
  onAddWslHost,
  wslHostsPausedNote,
  onOpenWslHostsSetting,
  onManageHosts = openManageHostsSettings
}: AddRepoHostSelectorProps): React.JSX.Element | null {
  const t = useTranslate()
  const hostLabelId = useId()
  const [addHostOpen, setAddHostOpen] = useState(false)
  const searchableHosts = useMemo(
    () => hosts.map((host) => ({ ...host, searchText: sidebarHostDisplayLabel(host, t) })),
    [hosts, t]
  )
  const ambiguousHostLabels = useMemo(() => {
    const counts = new Map<string, number>()
    for (const host of searchableHosts) {
      counts.set(host.searchText, (counts.get(host.searchText) ?? 0) + 1)
    }
    return new Set(
      searchableHosts
        .filter((host) => (counts.get(host.searchText) ?? 0) > 1)
        .map((host) => host.searchText)
    )
  }, [searchableHosts])
  const rows = useBoundedHostRows(searchableHosts, new Set(selectedHostId ? [selectedHostId] : []))
  const showHostSetupActions = Boolean(onAddSshHost || onAddRemoteServer || onAddWslHost)
  if (!shouldShowHostScopeControls(hosts) && !showHostSetupActions) {
    return null
  }

  const selectedHost = hosts.find((host) => host.id === selectedHostId) ?? hosts[0]
  if (!selectedHost) {
    return null
  }
  return (
    <div className="flex items-center gap-2 text-xs">
      <span id={hostLabelId} className="font-medium text-muted-foreground">
        {t('auto.components.sidebar.AddRepoHostSelector.host', 'Host')}
      </span>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            role="combobox"
            aria-expanded={open}
            aria-labelledby={hostLabelId}
            className="h-7 min-w-0 max-w-[18rem] gap-1.5 rounded-md border border-border bg-muted/30 px-2 text-xs font-medium text-foreground hover:bg-accent hover:text-accent-foreground"
          >
            <span className="min-w-0 truncate">{sidebarHostDisplayLabel(selectedHost, t)}</span>
            {selectedHost.health !== 'local' ? (
              <span
                title={getAddRepoHostStatusDetail(selectedHost, t)}
                className="shrink-0 text-[11px] font-normal text-muted-foreground"
              >
                {getSidebarHostHealthLabel(
                  selectedHost.health,
                  selectedHost.blockedReason,
                  t,
                  selectedHost.vmState
                )}
              </span>
            ) : null}
            <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[min(340px,calc(100vw-1rem))] min-w-[var(--radix-popover-trigger-width)] p-0"
        >
          <Command shouldFilter={false} label={searchHostsLabel(t)}>
            {rows.searchable ? (
              <CommandInput
                value={rows.query}
                onValueChange={rows.setQuery}
                placeholder={searchHostsLabel(t)}
                aria-label={searchHostsLabel(t)}
              />
            ) : null}
            <CommandList>
              <div className="p-1">
                {/* Why hidden while searching: Enter must pick the matching host, not open setup. */}
                {showHostSetupActions && rows.query === '' ? (
                  <Popover open={addHostOpen} onOpenChange={setAddHostOpen}>
                    <PopoverTrigger asChild>
                      <CommandItem
                        value="Add remote host SSH host Orca server"
                        density="flush"
                        onSelect={() => setAddHostOpen(true)}
                      >
                        <FilePathCursorTooltip
                          path={
                            onAddWslHost
                              ? t(
                                  'auto.components.sidebar.AddRepoHostSelector.addRemoteHostDetailWithWsl',
                                  'SSH host, Orca server, or WSL distro'
                                )
                              : t(
                                  'auto.components.sidebar.AddRepoHostSelector.addRemoteHostDetail',
                                  'SSH host or Orca server'
                                )
                          }
                        >
                          <div className={cn(COMBOBOX_MENU_ROW, 'w-full text-muted-foreground')}>
                            <Plus className="size-3.5 shrink-0" />
                            <span className="min-w-0 flex-1 truncate">
                              {t(
                                'auto.components.sidebar.AddRepoHostSelector.addRemoteHost',
                                'Add remote host'
                              )}
                            </span>
                            <ChevronRight className="size-3.5 shrink-0" />
                          </div>
                        </FilePathCursorTooltip>
                      </CommandItem>
                    </PopoverTrigger>
                    <PopoverContent align="start" side="right" className="w-72 p-1" sideOffset={8}>
                      {onAddSshHost ? (
                        <FilePathCursorTooltip
                          path={t(
                            'auto.components.sidebar.AddRepoHostSelector.addSshHostDetail',
                            'Connect to a machine over SSH.'
                          )}
                        >
                          <button
                            type="button"
                            className={cn(
                              COMBOBOX_MENU_ROW,
                              'w-full text-left hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                            )}
                            onClick={() => {
                              setAddHostOpen(false)
                              onOpenChange(false)
                              onAddSshHost()
                            }}
                          >
                            <span className="truncate">
                              {t(
                                'auto.components.sidebar.AddRepoHostSelector.addSshHost',
                                'Add SSH host'
                              )}
                            </span>
                          </button>
                        </FilePathCursorTooltip>
                      ) : null}
                      {onAddRemoteServer ? (
                        <FilePathCursorTooltip
                          path={t(
                            'auto.components.sidebar.AddRepoHostSelector.addRemoteServerDetail',
                            'Orca on another computer, no SSH needed.'
                          )}
                        >
                          <button
                            type="button"
                            className={cn(
                              COMBOBOX_MENU_ROW,
                              'w-full text-left hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                            )}
                            onClick={() => {
                              setAddHostOpen(false)
                              onOpenChange(false)
                              onAddRemoteServer()
                            }}
                          >
                            <span className="truncate">
                              {t(
                                'auto.components.sidebar.AddRepoHostSelector.addRemoteServer',
                                'Add remote server'
                              )}
                            </span>
                          </button>
                        </FilePathCursorTooltip>
                      ) : null}
                      {!onAddWslHost && wslHostsPausedNote ? (
                        <p className="px-2.5 py-1.5 text-2xs text-muted-foreground">
                          {wslHostsPausedNote}
                        </p>
                      ) : null}
                      {onAddWslHost ? (
                        <FilePathCursorTooltip
                          path={t(
                            'auto.components.sidebar.AddRepoHostSelector.addWslHostDetailNative',
                            'Run an Orca server inside a WSL 2 distro.'
                          )}
                        >
                          <button
                            type="button"
                            className={cn(
                              COMBOBOX_MENU_ROW,
                              'w-full text-left hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                            )}
                            onClick={() => {
                              setAddHostOpen(false)
                              onOpenChange(false)
                              onAddWslHost()
                            }}
                          >
                            <span className="truncate">
                              {t(
                                'auto.components.sidebar.AddRepoHostSelector.addWslHost',
                                'Add WSL distro'
                              )}
                            </span>
                          </button>
                        </FilePathCursorTooltip>
                      ) : null}
                    </PopoverContent>
                  </Popover>
                ) : null}
                {showHostSetupActions && rows.query === '' ? (
                  <CommandItem
                    value="Manage hosts"
                    density="flush"
                    onSelect={() => {
                      onOpenChange(false)
                      onManageHosts()
                    }}
                  >
                    <div className={cn(COMBOBOX_MENU_ROW, 'w-full text-muted-foreground')}>
                      <Settings className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">
                        {t('auto.components.NewWorkspaceComposerCard.manageHosts', 'Manage hosts')}
                      </span>
                    </div>
                  </CommandItem>
                ) : null}
                {rows.shown.map((host) => {
                  const selected = host.id === selectedHostId
                  const disabled = !canSelectAddRepoHost(host)
                  const canConnectHost = canConnectAddRepoHost(host)
                  const canTurnOn =
                    host.wslUnavailable === 'turned-off' && onOpenWslHostsSetting !== undefined
                  const canConnect = canConnectHost || canTurnOn
                  const isConnecting = host.health === 'connecting'
                  const hostLabel = sidebarHostDisplayLabel(host, t)
                  const statusDetail = getAddRepoHostStatusDetail(host, t)
                  const tooltipText = host.failureReason || statusDetail
                  const showDetail = Boolean(statusDetail) && ambiguousHostLabels.has(hostLabel)
                  const rowContent = (
                    <div className={cn(COMBOBOX_MENU_ROW, 'w-full', showDetail && 'items-start')}>
                      <Check
                        className={cn(
                          'size-3.5 shrink-0 text-muted-foreground',
                          showDetail && 'mt-0.5',
                          selected ? 'opacity-70' : 'opacity-0'
                        )}
                      />
                      {showDetail ? (
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{hostLabel}</span>
                          <span className="block truncate text-[11px] leading-[15px] text-muted-foreground">
                            {statusDetail}
                          </span>
                        </span>
                      ) : (
                        <span className="min-w-0 flex-1 truncate">{hostLabel}</span>
                      )}
                      {canConnectHost ? (
                        <Button
                          type="button"
                          variant="link-muted"
                          size="xs-compact"
                          className="ml-2 -my-[2px] shrink-0 self-center"
                          disabled={isConnecting}
                          onClick={(event) => {
                            event.preventDefault()
                            event.stopPropagation()
                            onConnectHost?.(host.id)
                          }}
                        >
                          {isConnecting ? <Loader2 className="size-3 animate-spin" /> : null}
                          {isConnecting
                            ? t(
                                'auto.components.sidebar.AddRepoHostSelector.connecting',
                                'Connecting'
                              )
                            : t('auto.components.sidebar.AddRepoHostSelector.connect', 'Connect')}
                        </Button>
                      ) : canTurnOn ? (
                        <Button
                          type="button"
                          variant="link"
                          size="xs-compact"
                          className="ml-2 -my-[2px] shrink-0 self-center"
                          onClick={(event) => {
                            event.preventDefault()
                            event.stopPropagation()
                            onOpenChange(false)
                            onOpenWslHostsSetting()
                          }}
                        >
                          {t(
                            'auto.components.sidebar.AddRepoHostSelector.turnOnWslHosts',
                            'Turn on'
                          )}
                        </Button>
                      ) : null}
                    </div>
                  )
                  return (
                    <CommandItem
                      key={host.id}
                      value={`${hostLabel} ${host.detail}`}
                      density="flush"
                      disabled={disabled && !canConnect}
                      aria-disabled={disabled}
                      onSelect={() => {
                        if (disabled) {
                          return
                        }
                        onSelectHost(host.id)
                        onOpenChange(false)
                      }}
                    >
                      {tooltipText ? (
                        <FilePathCursorTooltip path={tooltipText}>
                          {rowContent}
                        </FilePathCursorTooltip>
                      ) : (
                        rowContent
                      )}
                    </CommandItem>
                  )
                })}
              </div>
            </CommandList>
            <HostListOverflowNote hiddenCount={rows.hiddenCount} />
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}
