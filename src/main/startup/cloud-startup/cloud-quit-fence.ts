import { mainProcessState as state } from '../main-process-state'
import { stopQuitService } from '../quit/quit-service-stop'

let cloudExitCommitted = false
let connectorQuitFenceHook: (() => void) | null = null

export const isMainProcessCloudFenced = (): boolean => cloudExitCommitted

export function registerMainProcessCloudQuitFence(hook: () => void): void {
  connectorQuitFenceHook = hook
}

/** Quit and relaunch: the relay host and the connector stop taking cloud work before teardown. */
export function fenceMainProcessCloudOnQuit(): void {
  if (cloudExitCommitted) {
    return
  }
  cloudExitCommitted = true
  connectorQuitFenceHook?.()
  stopQuitService('phone relay', () => state.core.relayHost?.stop())
}
