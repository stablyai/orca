import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { mainProcessState as state } from '../main-process-state'
import type { SharedBotHosts } from '../../bots/shared-with-me/shared-bot-hosts'
import { stopQuitService } from '../quit/quit-service-stop'
import { stopMainProcessCloudWebSessions } from './main-process-web-sessions-startup'

let sharedBotHosts: SharedBotHosts | null = null
let cloudExitCommitted = false

export const isMainProcessCloudFenced = (): boolean => cloudExitCommitted

export function setMainProcessSharedBotHosts(hosts: SharedBotHosts): void {
  sharedBotHosts = hosts
}

/** Re-reads the agents shared with this account, as after a sign-in or a wake. */
export function refreshSharedBotHosts(): void {
  void sharedBotHosts?.refresh()
}

/** This process's connector, for the startup, auth and quit hooks. */
export function mainProcessConnectorCloud(): ConnectorCloud | null {
  return state.core.runtime?.getConnectorCloud() ?? null
}

/** Quit and relaunch: the relay host and the connector stop taking cloud work before teardown. */
export function fenceMainProcessCloudOnQuit(): void {
  if (cloudExitCommitted) {
    return
  }
  cloudExitCommitted = true
  // Stop share reads before they can apply the fenced connector's sign-out refusal.
  stopQuitService('shared agents', () => sharedBotHosts?.stop())
  stopQuitService('connector', () => mainProcessConnectorCloud()?.fence())
  stopQuitService('phone relay', () => state.core.relayHost?.stop())
  stopQuitService('cloud web sessions', stopMainProcessCloudWebSessions)
}
