import { useEffect, useState } from 'react'
import { revealDashboardAgent } from '@/components/dashboard/navigation/reveal-dashboard-agent'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  normalizeExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { toWebTerminalSurfaceTabId } from '../../../../shared/workspace-layout/terminal-surface-id'
import { resolveLocalTabIdForHostSessionTab } from '@/runtime/web-session-tabs-sync/identity/tracking-mappings'
import type { TrayAgentPanelRevealIntent } from '../../../../shared/tray-agent-panel/tray-agent-panel-ipc'

// A paired server's tab is mirrored here under a local id; terminals use the web-terminal surface id.
function localTabId(hostId: string | null, worktreeId: string, hostTabId: string): string {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return hostTabId
  }
  return (
    resolveLocalTabIdForHostSessionTab({
      environmentId: host.environmentId,
      worktreeId,
      hostTabId
    }) ?? toWebTerminalSurfaceTabId(hostTabId)
  )
}

function carryOut(intent: TrayAgentPanelRevealIntent): void {
  const executionHostId = normalizeExecutionHostId(intent.target.hostId) ?? undefined
  if (intent.kind === 'agent') {
    const { repoId, worktreeId, leafId } = intent.target
    const tabId = localTabId(intent.target.hostId, worktreeId, intent.target.tabId)
    // Same reveal the dashboard uses: a structured chat opens its tab, a terminal its exact pane.
    if (revealDashboardAgent({ repoId, worktreeId, executionHostId, tabId, leafId })) {
      return
    }
  }
  // A pane that is gone still brings its workspace up.
  activateAndRevealWorkspace(
    intent.target.worktreeId,
    executionHostId ? { executionHostId } : undefined
  )
}

/** Main window: acts on menu-bar panel clicks, including one made before this window existed. */
export function TrayPanelRevealBridge(): null {
  useEffect(() => {
    const off = window.api.trayPanel?.onReveal(carryOut)
    void window.api.trayPanel
      ?.consumePendingReveal()
      .then((intent) => {
        if (intent) {
          carryOut(intent)
        }
      })
      .catch(() => undefined)
    return () => off?.()
  }, [])
  return null
}

/** Main window: true while the menu-bar panel is showing. */
export function useTrayPanelOpen(): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let changed = false
    const off = window.api.trayPanel?.onOpenChanged((next) => {
      changed = true
      setOpen(next)
    })
    // The panel may already be open when this window mounts; a change event that arrived first wins.
    void window.api.trayPanel
      ?.isOpen()
      .then((current) => {
        if (!changed) {
          setOpen(current)
        }
      })
      .catch(() => undefined)
    return () => off?.()
  }, [])
  return open
}
