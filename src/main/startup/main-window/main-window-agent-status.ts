import { ipcMain, type BrowserWindow, type IpcMainEvent } from 'electron'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { buildRendererAgentStatusEvent } from '../../agent-hooks/host/agent-hook-renderer-event'
import { setMigrationUnsupportedPtyListener } from '../../agent-hooks/observations/migration-unsupported-pty-state'
import { getDashboardPopoutWindow } from '../../window/dashboard-popout-window'
import { stopSyntheticTitleSpinnerTimer } from './synthetic-title-runtime'
import { mainProcessState as state } from '../main-process-state'

export type MainWindowAgentStatusOptions = {
  window: BrowserWindow
  onRecordAgentState: (agentType: string, status: string) => void
}

let portRequestListener: ((event: IpcMainEvent) => void) | null = null
const lastPaneMetaJson = new Map<string, string>()

export function installMainWindowAgentStatusListeners(options: MainWindowAgentStatusOptions): void {
  if (portRequestListener) {
    ipcMain.removeListener('agentStatus:requestPort', portRequestListener)
  }
  portRequestListener = (event: IpcMainEvent) => {
    if (!event.sender.isDestroyed()) {
      agentHookServer.connectRendererPort(event.sender)
    }
  }
  ipcMain.on('agentStatus:requestPort', portRequestListener)
  if (!options.window.isDestroyed()) {
    agentHookServer.connectRendererPort(options.window.webContents)
  }

  agentHookServer.setListener((row) => {
    if (row.structuredHost) {
      return
    }
    if (agentHookServer.isHosted()) {
      // Push per-pane runtime metadata to the utility host only when it changes.
      const runtime = state.core.runtime
      if (runtime) {
        const meta = {
          launchConfig: runtime.getLaunchStatementForPaneKey(row.paneKey, row.payload.agentType),
          orchestration: runtime.getAgentStatusOrchestrationContextForPaneKey(row.paneKey),
          terminalHandle: runtime.getAgentStatusTerminalHandleForPaneKey(row.paneKey)
        }
        const serialized = JSON.stringify(meta)
        if (lastPaneMetaJson.get(row.paneKey) !== serialized) {
          lastPaneMetaJson.set(row.paneKey, serialized)
          agentHookServer.updatePaneRendererMeta(row.paneKey, meta)
        }
      }
      // Utility host delivers agentStatus:set directly to renderers over MessagePort;
      // main only records state telemetry from its coalesced batch.
      if (!row.providerSessionOnly && row.programStatusOnly !== true && row.identityOnly !== true) {
        options.onRecordAgentState(row.payload.agentType ?? 'unknown', row.payload.state)
      }
      return
    }
    if (state.mainWindow?.isDestroyed()) {
      return
    }
    const runtime = state.core.runtime
    const statusEvent = buildRendererAgentStatusEvent(row, {
      launchConfig: runtime?.getLaunchStatementForPaneKey(row.paneKey, row.payload.agentType),
      orchestration: runtime?.getAgentStatusOrchestrationContextForPaneKey(row.paneKey),
      terminalHandle: runtime?.getAgentStatusTerminalHandleForPaneKey(row.paneKey)
    })
    if (!statusEvent) {
      return
    }
    if (row.providerSessionOnly) {
      state.mainWindow?.webContents.send('agentStatus:set', statusEvent)
      return
    }
    state.mainWindow?.webContents.send('agentStatus:set', statusEvent)
    getDashboardPopoutWindow()?.webContents.send('agentStatus:set', statusEvent)
    // A facet-only republish (progress tick) or a settled id is not a state the agent entered.
    if (row.programStatusOnly !== true && row.identityOnly !== true) {
      options.onRecordAgentState(row.payload.agentType ?? 'unknown', row.payload.state)
    }
  })
  agentHookServer.setPaneStatusClearListener((clear) => {
    if (agentHookServer.isHosted()) {
      if ('paneKey' in clear && lastPaneMetaJson.delete(clear.paneKey)) {
        agentHookServer.updatePaneRendererMeta(clear.paneKey, null)
      }
      return
    }
    if (state.mainWindow?.isDestroyed()) {
      return
    }
    state.mainWindow?.webContents.send('agentStatus:clear', clear)
    getDashboardPopoutWindow()?.webContents.send('agentStatus:clear', clear)
  })
  setMigrationUnsupportedPtyListener((event) => {
    if (state.mainWindow?.isDestroyed()) {
      return
    }
    if (event.type === 'set') {
      state.mainWindow?.webContents.send('agentStatus:migrationUnsupported', event.entry)
    } else {
      state.mainWindow?.webContents.send('agentStatus:migrationUnsupportedClear', {
        ptyId: event.ptyId
      })
    }
  })
}

export function clearMainWindowAgentStatusListeners(): void {
  if (portRequestListener) {
    ipcMain.removeListener('agentStatus:requestPort', portRequestListener)
    portRequestListener = null
  }
  // Detach window listeners before destroyed WebContents; only deliberate window recreation replays.
  agentHookServer.setListener(null)
  agentHookServer.setPaneStatusClearListener(null)
  setMigrationUnsupportedPtyListener(null)
  // Stop the timer only; retained working entries resume on reopened show without hook replay.
  stopSyntheticTitleSpinnerTimer()
}
