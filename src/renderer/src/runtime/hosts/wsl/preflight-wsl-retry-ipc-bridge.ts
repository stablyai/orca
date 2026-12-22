import { useAppStore } from '../../../store/index'
import { subscribeWslDistroRunning } from './wsl-distro-running-signal'

/** Main saw a WSL distro running (or backend restarted): re-ask what a stopped distro refused. */
export function registerPreflightWslRetryIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    subscribeWslDistroRunning(() => {
      const state = useAppStore.getState()
      if (state.preflightStatusError !== null) {
        void state.refreshPreflightStatus()
      }
      // A refused inventory is marked failed, so this re-detects it; a known list is reused.
      void state.ensureDetectedAgents()
    })
  )
}
