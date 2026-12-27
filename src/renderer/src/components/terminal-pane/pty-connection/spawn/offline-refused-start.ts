import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { wslBridgeOfflineRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import type { ColdRestoreAgentResumeStartup } from '../startup/fresh-spawn-types'
import type { PtyPaneStartup } from '../startup/pty-pane-startup'

type OfflineRefusedStartSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    'runtimeEnvironmentId' | 'transportStreamGeneration' | 'waitTeardowns' | 'tab'
  >

const refusedPaneKeys = new Set<string>()

/** The user's click was refused, so a later start of this pane is no longer that click's. */
export function wasRefusedOffline(paneKey: string): boolean {
  return refusedPaneKeys.has(paneKey)
}

/** A plain shell the offline WSL bridge refused. An agent's or a command's start isn't repeated. */
export function isPlainStartRefusedOffline(
  session: OfflineRefusedStartSession,
  message: string,
  startup: PtyPaneStartup | ColdRestoreAgentResumeStartup
): boolean {
  return (
    wslBridgeOfflineRefusal(message) !== null &&
    !session.runtimeEnvironmentId &&
    !session.tab?.launchAgent &&
    !startup?.command &&
    !startup?.resumeProviderSession &&
    !(startup && 'agentLaunch' in startup && startup.agentLaunch)
  )
}

/** Main knows no pane for a start this window ran, so the window repeats it, once, when the bridge is back. */
export function startOnceBridgeIsOnline(
  session: OfflineRefusedStartSession,
  message: string,
  wasOfflineAtStart: boolean,
  start: () => Promise<string | null>
): void {
  const generation = session.transportStreamGeneration
  // The window may hear that the bridge is back before it hears of this refusal.
  const missedIt =
    !useAppStore.getState().wslBridgeOffline &&
    (wasOfflineAtStart || !refusedPaneKeys.has(session.cacheKey))
  refusedPaneKeys.add(session.cacheKey)
  const run = (): void => {
    if (
      session.disposed ||
      generation !== session.transportStreamGeneration ||
      session.transport.getPtyId()
    ) {
      return
    }
    recordPtyConnectDiagnostic(`pane=${session.pane.id} -> START AGAIN, WSL BRIDGE ONLINE`)
    session.deps.onPtyErrorClearedRef?.current?.(session.pane.id, message)
    void start().then((ptyId) => ptyId && refusedPaneKeys.delete(session.cacheKey))
  }
  if (missedIt) {
    run()
    return
  }
  let wasOffline = useAppStore.getState().wslBridgeOffline
  const unsubscribe = subscribeAppStoreKeys(['wslBridgeOffline'], () => {
    const offline = useAppStore.getState().wslBridgeOffline
    const cameBack = wasOffline && !offline
    wasOffline = offline
    if (!cameBack) {
      return
    }
    unsubscribe()
    const index = session.waitTeardowns.indexOf(unsubscribe)
    if (index !== -1) {
      session.waitTeardowns.splice(index, 1)
    }
    run()
  })
  session.waitTeardowns.push(unsubscribe)
}
