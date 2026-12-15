import { BrowserWindow, ipcMain } from 'electron'
import {
  resolveAgentCliUpdateMode,
  type AgentCliAutoUpdateState
} from '../../../shared/updater/agent-cli-update-mode'
import { readDesktopCoreOwner } from '../../../shared/backend/desktop-core-owner-switch'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export function registerAgentCliAutoUpdate(store: Store, runtime: OrcaRuntimeService): void {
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
  const load = service.get
  let runner: ReturnType<typeof load> | undefined
  const get = () => (runner ??= load())
  const evaluate = async () => {
    if (
      readDesktopCoreOwner() === 'main' &&
      resolveAgentCliUpdateMode(store.getSettings()) === 'auto'
    ) {
      await (await get()).evaluate()
    }
  }
  ipcMain.handle('agentCliAutoUpdate:getState', () => state)
  ipcMain.handle('agentCliAutoUpdate:evaluate', evaluate)
  ipcMain.handle('agentCliAutoUpdate:claimPrompt', async () => (await get()).claimPrompt())
  store.onSettingsChanged((updates, settings) => {
    if ('agentCliUpdateMode' in updates || 'checkAgentCliUpdates' in updates) {
      if (resolveAgentCliUpdateMode(settings) !== 'auto') {
        void runner?.then((service) => service.cancel())
      } else {
        void evaluate()
      }
    }
  })
  void service.ready
    .then(evaluate)
    .catch((error) => console.warn('[agent-cli-update] Startup evaluation failed', error))
}
