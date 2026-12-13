import { BrowserWindow, ipcMain } from 'electron'
import {
  resolveAgentCliUpdateMode,
  type CliBatchHost,
  type CliBatchAnswer,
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
  const local = { environmentId: '', runtimeId: '', connectionGeneration: 0, pairingRevision: 0 }
  let leased = false
  let epoch = 0
  const due = new Map<string, number>()
  ipcMain.handle('agentCliAutoUpdate:getState', () => state)
  ipcMain.handle(
    'agentCliAutoUpdate:evaluate',
    async ({ sender }, hosts: CliBatchHost[] = []): Promise<CliBatchAnswer[]> => {
      const owner = BrowserWindow.fromWebContents(sender)
      const start = epoch
      const current = (dispatch = true) =>
        start === epoch &&
        owner &&
        !owner.isDestroyed() &&
        (!dispatch || (owner.isVisible() && !owner.isMinimized())) &&
        readDesktopCoreOwner() === 'main' &&
        resolveAgentCliUpdateMode(store.getSettings()) === 'auto'
      if (leased || !current()) {
        return []
      }
      leased = true
      try {
        const { desktopPolicyAllowsCliUpdates } =
          await import('../../agent-cli-update/agent-cli-auto-update')
        await service.ready
        const allowed = () => !!current() && desktopPolicyAllowsCliUpdates()
        if (!allowed()) {
          return []
        }
        const connected = () =>
          allowed() && store.getSettings().agentCliAutoUpdateScope === 'connected'
        const now = Date.now()
        const targets = connected() ? hosts.filter((h) => (due.get(h.runtimeId) ?? 0) <= now) : []
        const checked = (id: string) => due.set(id, Date.now() + 3600000)
        const before = state
        const [rows]: [CliBatchAnswer[], unknown] = await Promise.all([
          targets.length
            ? import('./agent-cli-update-batch').then((m) =>
                m.remoteCliBatch(targets, connected, checked)
              )
            : [],
          get().then((r) => (allowed() ? r.evaluate() : undefined))
        ])
        if (!current(false) || !desktopPolicyAllowsCliUpdates()) {
          return []
        }
        if (state !== before && (state.status === 'failed' || state.status === 'succeeded')) {
          rows.unshift({ ...local, outcome: state.status, targetVersion: state.targetVersion })
        }
        return rows
      } finally {
        leased = false
      }
    }
  )
  ipcMain.handle('agentCliAutoUpdate:claimPrompt', async (_, remote) =>
    (await get()).claimPrompt(remote === true)
  )
  store.onSettingsChanged((updates, settings) => {
    if (
      'agentCliUpdateMode' in updates ||
      'checkAgentCliUpdates' in updates ||
      'agentCliAutoUpdateScope' in updates
    ) {
      epoch++
      due.clear()
      if (resolveAgentCliUpdateMode(settings) !== 'auto') {
        void runner?.then((service) => service.cancel())
      }
    }
  })
}
