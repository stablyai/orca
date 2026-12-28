import { teamSharingOn } from '../../bots/team-share/team-sharing-switch'
import { app } from 'electron'
import { SharedBotHostStore } from '../../bots/shared-with-me/shared-bot-host-store'
import { keptSharedHostRegistry } from '../../bots/shared-with-me/shared-bot-host-key'
import { setSharedHosts } from '../../../shared/remote-runtime/pairing/shared-host-keys'
import { join } from 'node:path'
import type { ConnectorHost } from '../../connector-cloud/connector-host-install'
import { registerSharedBotHostsHandlers } from '../../ipc/shared-bot-hosts'
import { pairedRuntimeBrowserClientHostsAnyPage } from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { getLoadedBrowserHub, whenBrowserHubLoaded } from '../../browser/hub/browser-hub-loader'
import { installGoogleSetupHostWatch } from '../../google/google-setup-host-watch'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { onSystemResume } from '../../power/system-power-lifecycle'
import { whenBotSubsystemsLoaded } from '../../runtime/construction/bot-subsystems-slot'
import { remoteCliBrowserScopeWorkspaceId } from '../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { mainProcessState as state } from '../main-process-state'
import { installChatAppAccounts } from '../plugin-startup/install-chat-app-accounts'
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
  whenBotSubsystemsLoaded(({ installConnectorHost }) => {
    if (isMainProcessCloudFenced() || !state.store) {
      return
    }
    const deferred = connectAsked
    host = installConnectorHost({
      runtime,
      store: state.store,
      userDataPath,
      kind: serve ? 'serve' : 'desktop',
      isFenced: isMainProcessCloudFenced
    })
    if (!serve) {
      installChatAppAccounts(runtime, state.store, userDataPath)
    }
    if (deferred) {
      connectWhenProxyReady()
      // Shares read while no connector ran found none.
      refreshSharedBotHosts()
    }
  })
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
  if (serve) {
    // Its profile's kept shares, read only, so their mail is never taken for a share that ended.
    const kept = new SharedBotHostStore(userDataPath)
    const loaded = kept.load()
    setSharedHosts(
      keptSharedHostRegistry(
        kept,
        () => kept.list(),
        () => loaded,
        teamSharingOn
      )
    )
    return
  }
  const store = state.store
  const sharedBotHosts = registerSharedBotHostsHandlers({
    userDataPath,
    cloud: () => runtime.getConnectorCloud(),
    isFenced: isMainProcessCloudFenced,
    // Old homes go through the runtime's own delete, as a bot home's do.
    homes: {
      folderWorkspaceIds: () => store.getFolderWorkspaces().map((home) => home.id),
      deleteFolderWorkspace: (id) =>
        runtime.deleteFolderWorkspace(id, { discardUnsavedDrafts: true })
    },
    phoneSharesChanged: () => runtime.notifySharedBotsChanged(),
    ownAgents: () => ({
      bots: store.getBots(),
      hostKey: runtime.botShareDevices?.getE2EEPublicKey() ?? null
    }),
    onOwnKeyReady: (listener) => runtime.onBotShareHostKeyReady(listener)
  })
  setMainProcessSharedBotHosts(sharedBotHosts)
  onSystemResume(() => {
    host?.refreshLinearLogins()
    refreshSharedBotHosts()
  })
  // A share made while this window was in the background shows on return, not at the next idle read.
  let readOnFocusAt = 0
  app.on('browser-window-focus', () => {
    // The invite wake already said whether anything changed.
    if (mainProcessConnectorCloud()?.invites.up) {
      return
    }
    if (Date.now() - readOnFocusAt >= SHARED_BOT_HOSTS_FOCUS_READ_GAP_MS) {
      readOnFocusAt = Date.now()
      refreshSharedBotHosts()
    }
  })
}

// At most one focus read a minute: switching windows must not poll the cloud.
const SHARED_BOT_HOSTS_FOCUS_READ_GAP_MS = 60_000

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
