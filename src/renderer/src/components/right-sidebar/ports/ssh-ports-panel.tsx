import React, { useCallback, useMemo, useState } from 'react'
import { ChevronRight, Plus, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { cn } from '@/lib/class-names'
import { isConnectingSshStatus } from '@/ssh/ssh-connection-recoverability'
import { Collapse } from '@/components/ui/collapse'
import { resolvePortOpenInOrcaBrowser } from '@/lib/workspace-ports/workspace-port-browser-open'
import { browserUrlForPortForwardEntry } from '@/lib/workspace-ports/workspace-port-urls'
import type {
  EnrichedDetectedPort,
  PortForwardEntry,
  UnrestoredPortForward
} from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { openWorkspaceBrowserTab } from '@/lib/browser/workspace/workspace-browser-tab-open'
import { SshForwardedPortRow } from './ssh-forwarded-port-row'
import { SshUnrestoredPortRow } from './ssh-unrestored-port-row'
import { SshDetectedPortRow } from './ssh-detected-port-row'
import { SshPortForwardDialog, type PortForwardDialogState } from './ssh-port-forward-dialog'
import type { PortForwardOwner } from './port-forward-owner'
import { openForwardedUrlInSystemBrowser } from '@/lib/workspace-ports/forwarded-url-system-browser-open'
import {
  portForwardKey,
  portForwardRemoteHost
} from '@/lib/workspace-ports/port-forward-remote-host'

const NO_UNRESTORED: readonly UnrestoredPortForward[] = []

export function SshPortsPanel({
  activeConnectionId
}: {
  /** The SSH target this client dials for the active workspace. */
  activeConnectionId: string
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const connectionForwards = useAppStoreEntry('portForwardsByConnection', activeConnectionId)
  const unrestoredForwards = useAppStoreEntry(
    'unrestoredPortForwardsByConnection',
    activeConnectionId,
    (entry) => entry ?? NO_UNRESTORED
  )
  const detectedPortsByConnection = useAppStoreKey('detectedPortsByConnection')
  const sshStatus = useAppStoreKey(
    'sshConnectionStates',
    (sshConnectionStates) => sshConnectionStates.get(activeConnectionId)?.status
  )
  const activeWorktree = useActiveWorktree()

  const allForwards = useMemo(() => connectionForwards ?? [], [connectionForwards])

  const forwardedKeys = useMemo(() => {
    const set = new Set<string>()
    for (const f of allForwards) {
      set.add(portForwardKey(f.remoteHost, f.remotePort))
    }
    return set
  }, [allForwards])

  const allDetected = useMemo(() => {
    const ports = detectedPortsByConnection[activeConnectionId] ?? []
    return ports
      .filter((p) => !forwardedKeys.has(portForwardKey(p.host, p.port)))
      .map((p) => ({ ...p, targetId: activeConnectionId }))
      .sort((a, b) => a.port - b.port)
  }, [detectedPortsByConnection, activeConnectionId, forwardedKeys])

  const [forwardedCollapsed, setForwardedCollapsed] = useState(false)
  const [detectedCollapsed, setDetectedCollapsed] = useState(false)
  const [dialogState, setDialogState] = useState<PortForwardDialogState>({ mode: 'closed' })
  const owner = useMemo<PortForwardOwner>(
    () => ({ kind: 'ssh', targetId: activeConnectionId }),
    [activeConnectionId]
  )

  const handleForwardDetected = useCallback((port: EnrichedDetectedPort & { targetId: string }) => {
    setDialogState({
      mode: 'add',
      owner: { kind: 'ssh', targetId: port.targetId },
      defaults: {
        remotePort: port.port,
        remoteHost: portForwardRemoteHost(port.host),
        label: port.processName
      }
    })
  }, [])

  const handleEdit = useCallback(
    (entry: PortForwardEntry) => {
      setDialogState({ mode: 'edit', owner, entry })
    },
    [owner]
  )

  const activeWorktreeId = activeWorktree?.id
  const handleOpenForwardInBrowser = useCallback(
    (entry: PortForwardEntry, event?: React.MouseEvent<HTMLButtonElement>) => {
      const url = browserUrlForPortForwardEntry(entry)
      if (
        !resolvePortOpenInOrcaBrowser({
          settings,
          event,
          isMac: navigator.userAgent.includes('Mac')
        })
      ) {
        void openForwardedUrlInSystemBrowser(url, entry, 'ssh')
        return
      }
      if (!activeWorktreeId) {
        toast.error(
          translate(
            'auto.components.right.sidebar.PortsPanel.409afcc145',
            'No workspace selected for the browser.'
          )
        )
        return
      }
      void openWorkspaceBrowserTab({
        workspaceId: activeWorktreeId,
        url,
        intent: { kind: 'url' }
      }).catch((error) => {
        toast.error(errorMessage(error))
      })
    },
    [activeWorktreeId, settings]
  )

  const handleDialogClose = useCallback(() => {
    setDialogState({ mode: 'closed' })
  }, [])

  if (sshStatus !== 'connected') {
    return (
      <div className="flex flex-col items-center justify-center-safe h-full overflow-y-auto scrollbar-sleek px-4 py-4 text-center text-muted-foreground">
        <Unplug size={32} className="mb-3 opacity-50" />
        <p className="text-sm font-medium">
          {t('auto.components.right.sidebar.PortsPanel.a2f1a47f42', 'SSH connection lost')}
        </p>
        {isConnectingSshStatus(sshStatus) ? (
          <p className="text-xs mt-1">
            {t('auto.components.right.sidebar.PortsPanel.d4c3cd679c', 'Reconnecting...')}
          </p>
        ) : null}
        {/* Saved forwards stay removable offline; main edits them without a connection. */}
        {unrestoredForwards.length > 0 && (
          <div className="mt-4 w-full text-left">
            {unrestoredForwards.map((forward) => (
              <SshUnrestoredPortRow
                key={`${forward.localPort}:${forward.remoteHost}:${forward.remotePort}`}
                targetId={activeConnectionId}
                forward={forward}
              />
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto scrollbar-sleek">
      <div className="flex items-center justify-between px-3 py-2 border-b border-border">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t('auto.components.right.sidebar.PortsPanel.6bc058dbe1', 'Ports')}
        </span>
        <button
          type="button"
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
          onClick={() => setDialogState({ mode: 'add', owner, defaults: {} })}
        >
          <Plus size={14} />
          {t('auto.components.right.sidebar.PortsPanel.a103dae837', 'Add')}
        </button>
      </div>

      {allForwards.length + unrestoredForwards.length > 0 && (
        <div className="px-3 pt-2">
          <button
            type="button"
            className="flex items-center gap-1 w-full text-left mb-1"
            onClick={() => setForwardedCollapsed((v) => !v)}
            aria-expanded={!forwardedCollapsed}
            aria-controls="ssh-forwarded-ports-section"
          >
            <span className="min-w-0 truncate text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {t('auto.components.right.sidebar.PortsPanel.ddbe58d74e', 'Forwarded')}
            </span>
            <span className="ml-1 shrink-0 text-[10px] text-muted-foreground/60">
              {allForwards.length + unrestoredForwards.length}
            </span>
            <ChevronRight
              size={12}
              className={cn(
                'shrink-0 text-muted-foreground transition-transform',
                !forwardedCollapsed && 'rotate-90'
              )}
            />
          </button>
          <Collapse open={!forwardedCollapsed} id="ssh-forwarded-ports-section">
            <div>
              {allForwards.map((entry) => (
                <SshForwardedPortRow
                  key={entry.id}
                  owner={owner}
                  entry={entry}
                  onEdit={() => handleEdit(entry)}
                  onOpenInBrowser={(event) => handleOpenForwardInBrowser(entry, event)}
                />
              ))}
              {unrestoredForwards.map((forward) => (
                <SshUnrestoredPortRow
                  key={`${forward.localPort}:${forward.remoteHost}:${forward.remotePort}`}
                  targetId={activeConnectionId}
                  forward={forward}
                />
              ))}
            </div>
          </Collapse>
        </div>
      )}

      {allDetected.length > 0 && (
        <div className="px-3 pt-2">
          <button
            type="button"
            className="flex items-center gap-1 w-full text-left mb-1"
            onClick={() => setDetectedCollapsed((v) => !v)}
            aria-expanded={!detectedCollapsed}
            aria-controls="ssh-detected-ports-section"
          >
            <span className="min-w-0 truncate text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {t('auto.components.right.sidebar.PortsPanel.36b1b2984a', 'Detected')}
            </span>
            <span className="ml-1 shrink-0 text-[10px] text-muted-foreground/60">
              {allDetected.length}
            </span>
            <ChevronRight
              size={12}
              className={cn(
                'shrink-0 text-muted-foreground transition-transform',
                !detectedCollapsed && 'rotate-90'
              )}
            />
          </button>
          <Collapse open={!detectedCollapsed} id="ssh-detected-ports-section">
            <div>
              {allDetected.map((port) => (
                <SshDetectedPortRow
                  key={`${port.targetId}-${port.host}-${port.port}`}
                  port={port}
                  onForward={() => handleForwardDetected(port)}
                />
              ))}
            </div>
          </Collapse>
        </div>
      )}

      {allForwards.length === 0 && unrestoredForwards.length === 0 && allDetected.length === 0 && (
        <div className="flex flex-col items-center justify-center flex-1 px-4 text-center text-muted-foreground">
          <p className="text-sm">
            {t('auto.components.right.sidebar.PortsPanel.1f0d2a24f9', 'No forwarded ports')}
          </p>
          <p className="text-xs mt-1 mb-3">
            {t(
              'auto.components.right.sidebar.PortsPanel.04efd3dad4',
              'Forward a port to access remote services on your local machine.'
            )}
          </p>
          <button
            type="button"
            className="text-xs px-3 py-1.5 rounded bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
            onClick={() => setDialogState({ mode: 'add', owner, defaults: {} })}
          >
            {t('auto.components.right.sidebar.PortsPanel.907eb53ed2', 'Forward a Port')}
          </button>
        </div>
      )}

      <SshPortForwardDialog state={dialogState} onClose={handleDialogClose} />
    </div>
  )
}
