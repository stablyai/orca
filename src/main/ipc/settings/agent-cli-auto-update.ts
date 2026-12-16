import { captureAgentCliPolicy } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { BrowserWindow, ipcMain } from 'electron'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export function registerAgentCliAutoUpdate(runtime: OrcaRuntimeService): void {
  const service = runtime.agentCliAutoUpdate()
  let state = service.state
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
