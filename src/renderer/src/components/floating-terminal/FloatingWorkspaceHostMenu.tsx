import { useEffect, useMemo, useState } from 'react'
import { Server, TerminalSquare } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import {
  useDetectedAgents,
  type AgentDetectionTarget
} from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { getExecutionHostHealthLabel } from '@/runtime/hosts/display/runtime-host-copy'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { AppState } from '@/store/types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { orderAgentLaunchPickerAgents } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../../../shared/execution-host/execution-host-registry'
import type { ExecutionHostRegistryEntry } from '../../../../shared/execution-host/execution-host-registry-entry'
import { getHostDisplayLabelOverrides } from '../../../../shared/execution-host/host-setting-overrides'
import { toRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type {
  RuntimeTerminalListResultWithoutPreview,
  RuntimeTerminalSummaryWithoutPreview
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'

type FloatingWorkspaceHostMenuActions = {
  onNewTerminal: (hostId: ExecutionHostId) => void
  onLaunchAgent: (agent: TuiAgent, hostId: ExecutionHostId) => void
  onOpenRunningTerminal: (
    hostId: ExecutionHostId,
    terminal: RuntimeTerminalSummaryWithoutPreview
  ) => void
}

/** The terminals running in a server's own floating workspace that this window does not show yet. */
function useHostFloatingTerminals(
  environmentId: string | null
): RuntimeTerminalSummaryWithoutPreview[] {
  const [terminals, setTerminals] = useState<RuntimeTerminalSummaryWithoutPreview[]>([])
  useEffect(() => {
    if (!environmentId) {
      return
    }
    let current = true
    void callRuntimeRpc<RuntimeTerminalListResultWithoutPreview>(
      { kind: 'environment', environmentId },
      'terminal.list',
      {
        worktree: toRuntimeWorktreeSelector(FLOATING_TERMINAL_WORKTREE_ID),
        includeVisualLayouts: false,
        includePreview: false
      },
      { timeoutMs: 15_000 }
    )
      .then((result) => {
        if (current) {
          setTerminals(result.terminals.filter((terminal) => terminal.connected))
        }
      })
      // The rows that start something new do not depend on this listing.
      .catch(() => {})
    return () => {
      current = false
    }
  }, [environmentId])
  const shownPtyIds = useAppStoreFields(['tabsByWorktree', 'ptyIdsByTabId'], (state) =>
    (state.tabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? [])
      .flatMap((tab) => state.ptyIdsByTabId[tab.id] ?? [])
      .join('\n')
  )
  const shown = new Set(shownPtyIds.split('\n'))
  return terminals.filter(
    (terminal) => !shown.has(toRemoteRuntimePtyId(terminal.handle, environmentId))
  )
}

/**
 * The paired Orca servers a floating tab can open on, whichever server the app is focused on. A
 * directly dialed SSH host is left out: it has no floating directory of its own to start in.
 */
export function floatingWorkspaceRemoteHosts(
  state: Pick<AppState, 'runtimeEnvironments' | 'settings'> & {
    runtimeStatusByEnvironmentId: RuntimeStatuses
  }
): ExecutionHostRegistryEntry[] {
  return buildExecutionHostRegistry({
    repos: [],
    settings: null,
    hostSource: 'configured-only',
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeStatusByEnvironmentId: state.runtimeStatusByEnvironmentId,
    hostLabelOverrides: getHostDisplayLabelOverrides(state.settings)
  }).filter((host) => host.kind === 'runtime')
}

/** Rows closing the floating "+" menu: one submenu per paired server. Mounted only while it is open. */
export function FloatingWorkspaceHostMenu(
  actions: FloatingWorkspaceHostMenuActions
): React.JSX.Element | null {
  const t = useTranslate()
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const settings = useAppStoreKey('settings')
  const hosts = useMemo(
    () =>
      floatingWorkspaceRemoteHosts({ runtimeEnvironments, runtimeStatusByEnvironmentId, settings }),
    [runtimeEnvironments, runtimeStatusByEnvironmentId, settings]
  )
  if (hosts.length === 0) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>
        {t(
          'auto.components.floating.terminal.FloatingWorkspaceHostMenu.heading',
          'Open on another host'
        )}
      </DropdownMenuLabel>
      {hosts.map((host) => {
        const available = host.health === 'available'
        return (
          <DropdownMenuSub key={host.id}>
            <DropdownMenuSubTrigger disabled={!available} title={host.label}>
              <Server />
              <span className="min-w-0 flex-1 truncate">{host.label}</span>
              {available ? null : (
                <DropdownMenuShortcut>
                  {getExecutionHostHealthLabel(host.health, host.blockedReason, t, host.vmState)}
                </DropdownMenuShortcut>
              )}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent scrollable className="w-56">
              <FloatingWorkspaceHostItems hostId={host.id} {...actions} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )
      })}
    </>
  )
}

/** Mounted on hover, so a server's agents are only listed once its submenu opens. */
function FloatingWorkspaceHostItems({
  hostId,
  onNewTerminal,
  onLaunchAgent,
  onOpenRunningTerminal
}: FloatingWorkspaceHostMenuActions & { hostId: ExecutionHostId }): React.JSX.Element {
  const t = useTranslate()
  const host = parseExecutionHostId(hostId)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const target = useMemo<AgentDetectionTarget | undefined>(
    () => (environmentId ? { kind: 'runtime', environmentId } : undefined),
    [environmentId]
  )
  const { detectedIds, isLoading } = useDetectedAgents(target)
  const defaultAgent = useAppStoreKey('settings', (settings) => settings?.defaultTuiAgent)
  const disabledAgents = useAppStoreKey('settings', (settings) => settings?.disabledTuiAgents)
  const agents = orderAgentLaunchPickerAgents(defaultAgent, detectedIds ?? [], disabledAgents)
  const running = useHostFloatingTerminals(environmentId)
  return (
    <>
      <DropdownMenuItem onSelect={() => onNewTerminal(hostId)}>
        <TerminalSquare />
        {t('auto.components.tab.bar.TabBar.d364f3c8d4', 'New Terminal')}
      </DropdownMenuItem>
      {agents.length > 0 ? <DropdownMenuSeparator /> : null}
      {agents.map((agent) => (
        <DropdownMenuItem key={agent} onSelect={() => onLaunchAgent(agent, hostId)}>
          <AgentIcon agent={agent} size={14} />
          <span className="min-w-0 flex-1 truncate">
            {getAgentCatalog().find((entry) => entry.id === agent)?.label ?? agent}
          </span>
        </DropdownMenuItem>
      ))}
      {detectedIds === null && isLoading ? (
        <DropdownMenuItem disabled>
          {t('auto.components.tab.bar.QuickLaunchButton.agentsLoading', 'Loading agents')}
        </DropdownMenuItem>
      ) : null}
      {running.length > 0 ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>
            {t(
              'auto.components.floating.terminal.FloatingWorkspaceHostMenu.running',
              'Running on this server'
            )}
          </DropdownMenuLabel>
        </>
      ) : null}
      {running.map((terminal) => (
        <DropdownMenuItem
          key={terminal.handle}
          onSelect={() => onOpenRunningTerminal(hostId, terminal)}
        >
          <TerminalSquare />
          <span className="min-w-0 flex-1 truncate">
            {terminal.paneTitle || terminal.title || t('tabHoverCard.terminal', 'Terminal')}
          </span>
        </DropdownMenuItem>
      ))}
    </>
  )
}
