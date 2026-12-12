import { BrowserWindow, ipcMain } from 'electron'
import {
  resolveAgentCliUpdateMode,
  type AgentCliAutoUpdateState
} from '../../../shared/updater/agent-cli-update-mode'
import { readDesktopCoreOwner } from '../../../shared/backend/desktop-core-owner-switch'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { structuredAgentIdle } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionHostRefusal } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'

export function registerAgentCliAutoUpdate(store: Store, runtime: OrcaRuntimeService): void {
  let state: AgentCliAutoUpdateState = { agent: 'claude', status: 'idle' }
  let recovered = false
  const busy = () => !structuredAgentIdle('claude', recovered) || runtime.hasLocalAgentPty('claude')
  const load = async () => {
    const { createAgentCliAutoUpdate } =
      await import('../../agent-cli-update/agent-cli-auto-update')
    return createAgentCliAutoUpdate(store, busy, (next) => {
      state = next
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send('agentCliAutoUpdate:changed', state)
        }
      }
    })
  }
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
  void runtime.structuredAgentSessionLaunchContinuation.continued
    .then(async (outcome) => {
      await outcome.goneCut
      recovered =
        !outcome.cutUnknown || (outcome.noHost === true && !structuredAgentSessionHostRefusal())
      return evaluate()
    })
    .catch((error) => console.warn('[agent-cli-update] Startup evaluation failed', error))
}
