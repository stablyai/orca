import { isValidPaneKey } from '../../agent-hooks/server/panes/pane-cache-keys'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { parseLegacyNumericPaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  clearMigrationUnsupportedPtysByTabPrefix,
  clearMigrationUnsupportedPtysForPaneKey
} from '../../agent-hooks/observations/migration-unsupported-pty-state'
import { isValidAgentStatusDropTabId } from '../../agent-hooks/observations/agent-status-ipc-boundary'
import type { IpcMainEvent } from 'electron'
import type { AgentStatusNotifyRegistrar } from './agent-pane-authority-ipc'

/** Dismissal preserves live pane caches; confirmed exits must clear latches that could revive a stale working row. */
export function registerAgentStatusRowTeardownIpcHandlers(
  ipc: AgentStatusNotifyRegistrar,
  ignoresTabRetirement?: (event: IpcMainEvent) => boolean
): void {
  ipc.removeAllListeners?.('agentStatus:drop')
  ipc.removeAllListeners?.('agentStatus:reconcileEndedProcess')
  ipc.removeAllListeners?.('agentStatus:dropByTabPrefix')

  ipc.on('agentStatus:drop', (_event, paneKey: unknown) => {
    if (
      typeof paneKey !== 'string' ||
      (!isValidPaneKey(paneKey) && parseLegacyNumericPaneKey(paneKey) === null)
    ) {
      return
    }
    try {
      // Dismiss the row without wiping prompt/tool caches needed by the still-live pane.
      agentHookServer.dropStatusEntry(paneKey)
      clearMigrationUnsupportedPtysForPaneKey(paneKey)
    } catch (err) {
      console.warn('[agent-hooks] dropStatusEntry failed:', err)
    }
  })

  // The shell-settle and row-retire callbacks both report one exit: a report during a running
  // reconcile runs once after it (which skips the proof if the first one ended the agent).
  const rerunByPaneKey = new Map<string, boolean>()
  const reconcilePaneExit = (paneKey: string): void => {
    if (rerunByPaneKey.has(paneKey)) {
      rerunByPaneKey.set(paneKey, true)
      return
    }
    rerunByPaneKey.set(paneKey, false)
    void agentHookServer
      .reconcilePaneProcessExit(paneKey)
      .catch((err) => console.warn('[agent-hooks] reconcilePaneProcessExit failed:', err))
      .finally(() => {
        const rerun = rerunByPaneKey.get(paneKey)
        rerunByPaneKey.delete(paneKey)
        if (rerun) {
          reconcilePaneExit(paneKey)
        }
      })
  }
  ipc.on('agentStatus:reconcileEndedProcess', (_event, paneKey: unknown) => {
    if (typeof paneKey !== 'string' || !isValidPaneKey(paneKey)) {
      return
    }
    try {
      // Confirmed process exit must clear latches with the row (STA-4612).
      reconcilePaneExit(paneKey)
      clearMigrationUnsupportedPtysForPaneKey(paneKey)
    } catch (err) {
      console.warn('[agent-hooks] reconcileEndedProcessForPaneKeys failed:', err)
    }
  })

  ipc.on('agentStatus:dropByTabPrefix', (event, tabId: unknown) => {
    if (ignoresTabRetirement?.(event) || !isValidAgentStatusDropTabId(tabId)) {
      return
    }
    try {
      agentHookServer.dropStatusEntriesByTabPrefix(tabId)
      clearMigrationUnsupportedPtysByTabPrefix(tabId)
    } catch (err) {
      console.warn('[agent-hooks] dropStatusEntriesByTabPrefix failed:', err)
    }
  })
}
