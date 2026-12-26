import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import { answerAgentCliAutoUpdateCard } from '../../agent-cli-update/agent-cli-consent'
import { app, BrowserWindow, ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import { onSystemResume } from '../../power/system-power-lifecycle'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  AGENT_CLI_AUTO_UPDATE_FIRST_DAY_MS,
  nextAgentCliAutoUpdateDefault,
  pendingAgentCliAutoUpdateDefault
} from '../../../shared/updater/agent-cli-update-mode'

type DefaultStore = Pick<Store, 'getSettings' | 'updateSettings'> &
  StorePartsPick<{ preferences: 'getOnboarding' }>

/** Turns auto-update on by default when it is due, holding one timer only during a first day. */
export function followAgentCliAutoUpdateDefault(store: DefaultStore, installedVersion: string) {
  let timer: NodeJS.Timeout | undefined
  let stopResume: (() => void) | undefined
  const dispose = () => {
    clearTimeout(timer)
    stopResume?.()
    timer = undefined
    stopResume = undefined
  }
  const settle = () => {
    const now = Date.now()
    const onboardingOpen = store.parts.preferences.getOnboarding().closedAt === null
    const next = nextAgentCliAutoUpdateDefault(
      store.getSettings(),
      onboardingOpen,
      installedVersion,
      now
    )
    if (next) {
      store.updateSettings({ agentCliAutoUpdateDefault: next }, { notifyListeners: true })
    }
    const pending = pendingAgentCliAutoUpdateDefault(store.getSettings())
    if (!pending) {
      return dispose()
    }
    clearTimeout(timer)
    timer = undefined
    // Past due with onboarding open: closing it settles, so there is nothing to wait for.
    if (pending.startsAt > now) {
      const wait = Math.min(pending.startsAt - now, AGENT_CLI_AUTO_UPDATE_FIRST_DAY_MS)
      timer = setTimeout(settle, wait).unref()
    }
    // Timers pause while the computer sleeps.
    stopResume ??= onSystemResume(settle)
  }
  settle()
  return { settle, dispose }
}

export function registerAgentCliAutoUpdate(runtime: OrcaRuntimeService, store: Store): void {
  const service = runtime.agentCliAutoUpdate()
  const byDefault = followAgentCliAutoUpdateDefault(store, app.getVersion())
  app.once('will-quit', byDefault.dispose)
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
  ipcMain.handle('agentCliAutoUpdate:evaluate', () => {
    byDefault.settle()
    service.loaded?.schedule()
  })
  ipcMain.handle('agentCliAutoUpdate:answerCard', (_event, mode: unknown) => {
    if (mode !== 'auto' && mode !== 'remind') {
      throw new Error('Invalid agent CLI update choice')
    }
    return answerAgentCliAutoUpdateCard(store, mode)
  })
}
