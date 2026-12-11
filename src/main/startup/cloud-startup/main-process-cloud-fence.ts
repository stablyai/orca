import { mainProcessState as state } from '../main-process-state'
import { stopQuitService } from '../quit/quit-service-stop'

let cloudExitCommitted = false
let stopSharedBotHosts: (() => void) | null = null

export const isMainProcessCloudFenced = (): boolean => cloudExitCommitted

export function setMainProcessSharedBotHostsStop(stop: (() => void) | null): void {
  stopSharedBotHosts = stop
}

/** Quit and relaunch: the relay host and the connector stop taking cloud work before teardown. */
export function fenceMainProcessCloudOnQuit(): void {
  if (cloudExitCommitted) {
    return
  }
  cloudExitCommitted = true
  // Stop share reads before they can apply the fenced connector's sign-out refusal.
  stopQuitService('shared agents', () => stopSharedBotHosts?.())
  stopQuitService('connector', () => state.core.runtime?.getConnectorCloud()?.fence())
  stopQuitService('phone relay', () => state.core.relayHost?.stop())
}
