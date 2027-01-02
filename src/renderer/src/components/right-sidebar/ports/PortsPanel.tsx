import React, { useMemo } from 'react'
import { Server } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { LocalWorkspacePortsPanel } from './local-workspace-ports-panel'
import { SshPortsPanel } from './ssh-ports-panel'
import { HostScopedPortsPanel } from './host-scoped-ports-panel'
import {
  getPortsPanelOwnerKey,
  portsPanelForwardEnvironmentId,
  portsPanelForwardTargetId,
  portsPanelHostForOwnerKey
} from './ports-panel-host'

export default function PortsPanel({
  isVisible,
  workspaceIdOverride,
  workspaceExecutionHostIdOverride
}: {
  isVisible: boolean
  /** Optional workspace id override (e.g., a Project Bot's bound project checkout). */
  workspaceIdOverride?: string | null
  /** Optional host override matching `workspaceIdOverride` when multiple hosts share an id. */
  workspaceExecutionHostIdOverride?: ExecutionHostId | null
}): React.JSX.Element {
  const t = useTranslate()
  const activeWorktree = useActiveWorktree()
  const workspaceId = workspaceIdOverride ?? activeWorktree?.id ?? null
  const ownerKey = useAppStore((state) =>
    getPortsPanelOwnerKey(state, workspaceId, workspaceExecutionHostIdOverride)
  )
  const host = useMemo(() => portsPanelHostForOwnerKey(ownerKey), [ownerKey])
  const sshForwardTargetId = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    portsPanelForwardTargetId(host, runtimeEnvironments)
  )
  const scopedHost = useMemo(
    () =>
      host.kind === 'host-scoped' && workspaceId
        ? { route: host.route, executionHostId: host.executionHostId, worktreeId: workspaceId }
        : null,
    [host, workspaceId]
  )

  if (!workspaceId) {
    return <LocalWorkspacePortsPanel isVisible={isVisible} runtimeTarget={null} />
  }
  if (scopedHost) {
    return <HostScopedPortsPanel host={scopedHost} isVisible={isVisible} />
  }
  switch (host.kind) {
    case 'direct-ssh':
      return <SshPortsPanel key={host.connectionId} activeConnectionId={host.connectionId} />
    case 'endpoint':
      return (
        <LocalWorkspacePortsPanel
          isVisible={isVisible}
          runtimeTarget={host.target}
          sshForwardTargetId={sshForwardTargetId}
          forwardEnvironmentId={portsPanelForwardEnvironmentId(host, sshForwardTargetId)}
        />
      )
    case 'host-scoped':
    case 'unknown':
      return (
        <div className="flex flex-col items-center justify-center h-full px-4 text-center text-muted-foreground">
          <Server size={32} className="mb-3 opacity-50" />
          <p className="text-sm">
            {t('auto.components.right.sidebar.PortsPanel.153d3a8026', 'Workspace host unknown')}
          </p>
        </div>
      )
  }
}
