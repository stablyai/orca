import { app, ipcMain } from 'electron'
import { join } from 'node:path'
import type { ConnectorHost } from '../../connector-cloud/connector-host-install'
import { registerSharedBotHostsHandlers } from '../../ipc/shared-bot-hosts'
import { pairedRuntimeBrowserClientHostsAnyPage } from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { getLoadedBrowserHub, whenBrowserHubLoaded } from '../../browser/hub/browser-hub-loader'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { onSystemResume } from '../../power/system-power-lifecycle'
import { retireStateOfEndedSharedHosts } from '../../runtime/environments/saved-runtime-environments'
import { whenBotSubsystemsLoaded } from '../../runtime/construction/bot-subsystems-slot'
import { remoteCliBrowserScopeWorkspaceId } from '../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { mainProcessState as state } from '../main-process-state'
import {
  isMainProcessCloudFenced,
  mainProcessConnectorCloud,
  refreshSharedBotHosts,
  setMainProcessSharedBotHosts
} from './cloud-lifecycle'

/**
 * The desktop's or Electron `orca serve`'s connector, as this process's own Orca account.
 * Created before the window exists, so its sign-in and sign-out hooks always find it.
 */
export function installMainProcessConnectorCloud(serve: boolean): void {
  if (isMainProcessCloudFenced() || !state.core.runtime || !state.store) {
    return
  }
  const runtime = state.core.runtime
  const userDataPath = getProfileUserDataPath()
  // Now for a profile that loaded the bot subsystems before its runtime; else once they load on demand.
  whenBotSubsystemsLoaded(({ installConnectorHost, installGoogleSetupHostWatch }) => {
    if (isMainProcessCloudFenced() || !state.store) {
      return
    }
    const deferred = connectAsked
    const activeStore = state.store
    host = installConnectorHost({
      runtime,
      store: activeStore,
      userDataPath,
      kind: serve ? 'serve' : 'desktop',
      isFenced: isMainProcessCloudFenced
    })
    if (!serve) {
      void import('../plugin-startup/install-chat-app-accounts')
        .then(({ installChatAppAccounts }) =>
          installChatAppAccounts(runtime, activeStore, userDataPath)
        )
        .catch((error: unknown) => {
          console.warn('[chat-apps] Failed to install chat-app accounts:', error)
        })
    }
    // `orca serve` runs agents too, with its own offscreen browser or a paired desktop's.
    installGoogleSetupHostWatch(runtime, {
      setStandingDownloadClaim: (resolver) =>
        whenBrowserHubLoaded(({ browserManager }) =>
          browserManager.downloadClaims.setStandingClaim(resolver)
        ),
      getWorktreeIdForTab: (id) => getLoadedBrowserHub()?.browserManager.getWorktreeIdForTab(id),
      isRemoteHostedPage: (id) =>
        remoteCliBrowserScopeWorkspaceId() !== undefined ||
        (id !== undefined &&
          pairedRuntimeBrowserClientHostsAnyPage(
            getLoadedBrowserHub()?.browserManager.getOwningTabIdForPage(id) ?? id
          )),
      keyStagingDir: join(userDataPath, 'google-setup-keys')
    })
    if (deferred) {
      connectWhenProxyReady()
      // Shares read while no connector ran found none.
      refreshSharedBotHosts()
    }
  })
  if (serve) {
    const serveStore = state.store
    void import('../../bots/shared-with-me/server-shared-bot-hosts')
      .then(({ keepServerSharedBotHosts }) => {
        const shared = keepServerSharedBotHosts(
          userDataPath,
          serveStore,
          retireStateOfEndedSharedHosts
        )
        shared.start(runtime, isMainProcessCloudFenced, state.initialProxyApplicationReady)
        setMainProcessSharedBotHosts(shared.hosts)
      })
      .catch((error: unknown) => {
        console.warn('[bots] Failed to start server shared bot hosts:', error)
      })
    return
  }
  const store = state.store
  const sharedBotHosts = registerSharedBotHostsHandlers({
    userDataPath,
    isFenced: isMainProcessCloudFenced,
    runtime,
    store,
    registrar: ipcMain,
    onFocus: (listener) => app.on('browser-window-focus', listener)
  })
  setMainProcessSharedBotHosts(sharedBotHosts)
  onSystemResume(() => {
    host?.refreshLinearLogins()
    refreshSharedBotHosts()
  })
}

let host: ConnectorHost | null = null
let connectAsked = false

function connectWhenProxyReady(): void {
  void state.initialProxyApplicationReady.then(() => {
    // First: it needs no poll, so a connector that can't start doesn't stop it.
    host?.startPhoneAccess()
    mainProcessConnectorCloud()?.connect()
  })
}

// Registered with the relay; like it, the first request waits for the persisted proxy.
export function connectMainProcessConnectorCloud(): void {
  connectAsked = true
  connectWhenProxyReady()
}
