import { wslNotRunningRefusalDistro } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { useAppStore } from '../../../store/index'
import { subscribeWslDistroRunning } from './wsl-distro-running-signal'

/** Main saw a WSL distro running (or backend restarted): re-ask what a stopped distro refused. */
export function registerPreflightWslRetryIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    subscribeWslDistroRunning((distro) => {
      const state = useAppStore.getState()
      const retryPreflight =
        distro === null
          ? wslNotRunningRefusalDistro(state.preflightStatusError) !== null
          : state.preflightStatusError !== null
      if (retryPreflight) {
        void state.refreshPreflightStatus()
      }
      // A refused inventory is marked failed, so this re-detects it; a known list is reused.
      if (distro !== null || state.readLocalAgentInventoryRefusal() !== null) {
        void state.ensureDetectedAgents()
      }
    })
  )
}
