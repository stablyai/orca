import { registerAgentCliConsent } from '../../runtime/host-runtime-capabilities'
import { consentWrite } from '../../agent-cli-update/agent-cli-consent'
import {
  captureAgentCliPolicy,
  getActiveAgentCliPolicy
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { BrowserWindow, ipcMain } from 'electron'
import {
  effectiveAgentCliUpdateMode,
  type AgentCliAutoUpdateState
} from '../../../shared/updater/agent-cli-update-mode'
import { readDesktopCoreOwner } from '../../../shared/backend/desktop-core-owner-switch'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export function registerAgentCliAutoUpdate(store: Store, runtime: OrcaRuntimeService): void {
  registerAgentCliConsent(runtime, store)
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
      effectiveAgentCliUpdateMode(store.getSettings(), getActiveAgentCliPolicy()) === 'auto'
    ) {
      const fence = captureAgentCliPolicy()
      await (await get()).evaluate(fence)
    }
  }
  ipcMain.handle('agentCliAutoUpdate:getState', () => state)
  ipcMain.handle('agentCliAutoUpdate:evaluate', evaluate)
  ipcMain.handle('agentCliAutoUpdate:claimPrompt', async () => {
    const fence = captureAgentCliPolicy()
    return (await get()).claimPrompt(fence)
  })
  store.onSettingsChanged((updates, settings) => {
    if ('agentCliUpdateMode' in updates || 'checkAgentCliUpdates' in updates) {
      if (effectiveAgentCliUpdateMode(settings, getActiveAgentCliPolicy()) !== 'auto') {
        void runner?.then((service) => service.cancel())
      } else {
        void Promise.resolve(consentWrite(store)).then(evaluate)
      }
    }
  })
  void service.ready
    .then(evaluate)
    .catch((error) => console.warn('[agent-cli-update] Startup evaluation failed', error))
}
