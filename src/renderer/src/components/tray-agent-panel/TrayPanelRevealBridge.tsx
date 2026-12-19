import { useEffect, useRef, useState } from 'react'
import { revealDashboardAgent } from '@/components/dashboard/navigation/reveal-dashboard-agent'
import { getStructuredAgentSessionTabsByPaneKey } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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

// A chat's pane key names its conversation, not a tab: a reopened or restored chat shows in a tab of its own id.
function openChatTabId(
  worktreeId: string,
  tabId: string,
  leafId: string | null
): string | undefined {
  if (!leafId) {
    return undefined
  }
  const tabs = useAppStore.getState().unifiedTabsByWorktree[worktreeId]
  const tab = getStructuredAgentSessionTabsByPaneKey(tabs).get(`${tabId}:${leafId}`)
  return tab?.worktreeId === worktreeId ? tab.id : undefined
}

function carryOut(intent: TrayAgentPanelRevealIntent): void {
  const executionHostId = normalizeExecutionHostId(intent.target.hostId) ?? undefined
  if (intent.kind === 'agent') {
    const { repoId, worktreeId, leafId } = intent.target
    const tabId =
      openChatTabId(worktreeId, intent.target.tabId, leafId) ??
      localTabId(intent.target.hostId, worktreeId, intent.target.tabId)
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
  // Until the session is restored the clicked workspace is not listed yet, so a click waits for it.
  const ready = useAppStoreKey('workspaceSessionReady')
  const readyRef = useRef(ready)
  const held = useRef<TrayAgentPanelRevealIntent | null>(null)
  const clicks = useRef(0)

  useEffect(() => {
    const off = window.api.trayPanel?.onReveal((intent) => {
      clicks.current += 1
      if (readyRef.current) {
        carryOut(intent)
      } else {
        held.current = intent
      }
    })
    return () => off?.()
  }, [])

  useEffect(() => {
    readyRef.current = ready
    if (!ready) {
      return
    }
    let active = true
    const live = held.current
    held.current = null
    const clicksBefore = clicks.current
    void window.api.trayPanel
      ?.consumePendingReveal()
      .then((pending) => {
        // A click carried out while this was in flight is newer than both.
        if (!active || clicks.current !== clicksBefore) {
          return
        }
        // One made after this window opened is newer than one made before it existed.
        const intent = live ?? pending
        if (intent) {
          carryOut(intent)
        }
      })
      .catch(() => {
        if (active && live && clicks.current === clicksBefore) {
          carryOut(live)
        }
      })
    return () => {
      active = false
    }
  }, [ready])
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
