import { captureAgentCliPolicy } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { BrowserWindow, ipcMain } from 'electron'
import type { AgentCliAutoUpdateState } from '../../../shared/updater/agent-cli-update-mode'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export function registerAgentCliAutoUpdate(runtime: OrcaRuntimeService): void {
  let state: AgentCliAutoUpdateState = { agent: 'claude', status: 'idle' }
  const service = runtime.agentCliAutoUpdate()
  service.changed = (next) => {
    state = next
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('agentCliAutoUpdate:changed', state)
      }
    }
  }
  ipcMain.handle('agentCliAutoUpdate:getState', () => state)
  ipcMain.handle('agentCliAutoUpdate:evaluate', () => service.loaded?.schedule())
  ipcMain.handle('agentCliAutoUpdate:claimPrompt', async () => {
    const fence = captureAgentCliPolicy()
    return (await service.get()).claimPrompt(fence)
  })
}
