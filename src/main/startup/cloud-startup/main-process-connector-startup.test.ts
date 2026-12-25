import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { CONNECTOR_PATHS } from '../../../shared/connectors/connector-cloud-contract'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import type { ConnectorHostOptions } from '../../connector-cloud/connector-host-install'
import { FakeConnectorCloud } from '../../connector-cloud/fake-connector-cloud.test-fixture'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import type { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import type * as ProfileIndex from '../../orca-profiles/profile-index-store'
import type * as ProfilePaths from '../../orca-profiles/profile-storage-paths'
import type { Store } from '../../persistence/loading-store/store'
import type { RelayHostOptions } from '../../runtime/mobile-cloud-relay/relay-host-install'
import { installMainWindowCloseLifecycle } from '../../window/main-window/main-window-close-lifecycle'

const fixture = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const handlers = new Map<string, (event: IpcMainInvokeEvent, args?: unknown) => unknown>()
  const app = Object.assign(new EventEmitter(), {
    quit: () => app.emit('before-quit', { defaultPrevented: false }),
    getVersion: () => '1.0.0',
    getPath: () => fixture.userDataPath
  })
  const cloud: {
    connector: ConnectorCloud | null
    relay: RelayHostOptions | null
    pollSignal: AbortSignal | null
  } = { connector: null, relay: null, pollSignal: null }
  return {
    ...cloud,
    app,
    handlers,
    ipcMain: new EventEmitter(),
    account: 'ada',
    userDataPath: '',
    sharesStopped: false,
    hookUpdates: true,
    awake: true,
    saved: false,
    relayStops: 0
  }
})

vi.mock('electron', () => ({
  app: fixture.app,
  ipcMain: Object.assign(fixture.ipcMain, {
    handle: (channel: string, handler: (event: IpcMainInvokeEvent, args?: unknown) => unknown) =>
      fixture.handlers.set(channel, handler),
    removeHandler: (channel: string) => fixture.handlers.delete(channel)
  }),
  powerMonitor: { on: () => {} },
  Menu: {},
  Notification: class {}
}))

vi.mock('../main-process-state', () => ({
  mainProcessState: {
    isQuitting: false,
    initialProxyApplicationReady: Promise.resolve(),
    agentAwakeService: { dispose: () => (fixture.awake = false) },
    core: {
      checkpointProfile: async () => {},
      uninstallHookStatusRepublish: () => (fixture.hookUpdates = false),
      runtime: {
        getConnectorCloud: () => fixture.connector,
        onBotShareHostKeyReady: () => () => {},
        flushPaneGrids: () => null,
        saveReattachedPaintLedger: () => null,
        stopRestoredMailRedrive: () => {},
        getOffscreenBrowserBackend: () => null,
        getAgentBrowserBridge: () => null,
        getEmulatorBridge: () => null,
        disposeSkillUploadSessions: async () => {},
        getRuntimeId: () => null,
        closeNotificationDismissals: async () => {},
        bots: {
          memory: { historySettled: async () => {} },
          slackIcons: { shownRecords: { finalSave: async () => {} } }
        }
      }
    },
    store: {
      getFolderWorkspaces: () => [],
      flushFinalOrThrowAsync: async () => (fixture.saved = true),
      freezeWritesAsync: async () => {}
    }
  }
}))

vi.mock('../../bots/bot-subsystems', async () => {
  const { ConnectorCloud } = await import('../../connector-cloud/connector-cloud')
  return {
    installConnectorHost: ({ isFenced, userDataPath }: ConnectorHostOptions) => {
      fixture.connector = new ConnectorCloud({
        isFenced,
        userDataPath,
        account: () => fixture.account,
        machine: fakeMachine(() => seam),
        origin: wire.origin,
        mintFor: (account) => wire.mintFor(account),
        fetchImpl: (input, init) => {
          if (new URL(String(input)).pathname === CONNECTOR_PATHS.poll) {
            fixture.pollSignal = init?.signal ?? null
          }
          return wire.fetch(input, init)
        }
      })
      return { refreshLinearLogins: () => {}, startPhoneAccess: () => {} }
    }
  }
})

vi.mock('../../runtime/mobile-cloud-relay/relay-host-install', () => ({
  installRelayHost: (options: RelayHostOptions) => {
    fixture.relay = options
    return {
      stop: () => {
        fixture.relayStops++
      }
    }
  }
}))

vi.mock('../../ipc/shared-bot-hosts', () => ({
  registerSharedBotHostsHandlers: () => ({
    stop: () => {
      fixture.sharesStopped = true
      throw new Error('test share-link close failure')
    }
  })
}))

vi.mock('../../agent-hooks/installation/managed-agent-hook-controls', () => ({
  removeManagedAgentHooksAsync: async () => []
}))
vi.mock('../../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    setBrowserGuestStateChangedListener: () => {},
    setWindowPageRowChangedListener: () => {},
    setOffscreenTabOpener: () => {},
    setServerPagePopupPresenter: () => {}
  }
}))
vi.mock('../../google/google-setup-host-watch', () => ({ installGoogleSetupHostWatch: vi.fn() }))
vi.mock('../../orca-profiles/profile-storage-paths', async (importOriginal) => ({
  ...(await importOriginal<typeof ProfilePaths>()),
  getProfileUserDataPath: () => fixture.userDataPath
}))
vi.mock('../../orca-profiles/cloud-session/profile-cloud-session-owner', () => ({
  flushUnsavedCloudSessions: () => {}
}))
vi.mock('../../orca-profiles/profile-index-store', async (importOriginal) => ({
  ...(await importOriginal<typeof ProfileIndex>()),
  getOrcaProfileListState: () => ({ activeProfileId: 'ada', profiles: [] }),
  setActiveOrcaProfile: (profileId: string) => {
    fixture.account = profileId
  }
}))
vi.mock('../../orca-profiles/storage/profile-persistence-deadline', () => ({
  flushActiveProfileBeforeRelaunch: async () => {}
}))
vi.mock('../../orca-profiles/managed-policy/managed-policy-state', () => ({
  isSignInRequiredByManagedPolicy: () => false
}))
vi.mock('../quit/app-relaunch', () => ({ relaunchApp: () => {} }))
vi.mock('../../ipc/browser/desktop-browser-bridge-reconcile', () => ({
  disposeDesktopBrowserBridgeControl: () => {}
}))
vi.mock('../../tray/system-tray', () => ({ destroySystemTray: () => {} }))
vi.mock('../../tray/mac-menu-bar-tray', () => ({ waitForMacMenuBarRetirement: async () => {} }))
vi.mock('../../dock/unread-badge', () => ({
  setUnreadDockBadgeCount: () => {},
  disposeUnreadDockBadge: () => {}
}))
vi.mock('../../macos-permissions/macos-tcc-prompt-notice', () => ({
  stopTccPromptNotice: () => {}
}))
vi.mock('../configure-process', () => ({ isDevParentShutdownRequested: () => false }))
// The real core shutdown runs; these leaves own sessions, daemons, watchers and tunnels this file
// never starts. Unmocked, will-quit cold-loads about 3,500 modules and passes the 30 s timeout in CI.
vi.mock('../../runtime/agent-session/installation/structured-agent-session-runtime', () => ({
  stopStructuredAgentSessionRuntime: async () => {}
}))
vi.mock('../quit/filesystem-watcher-quit-shutdown', () => ({
  shutdownWatchersOnce: async () => {}
}))
vi.mock('../../agent-hooks/server/agent-hook-server', () => ({
  agentHookServer: { stop: () => {} }
}))
vi.mock('../../ipc/ssh/ssh-shutdown-drain', () => ({ beginSshShutdown: async () => {} }))
vi.mock('../../providers/pty/kill-all', () => ({ killAllPty: () => {} }))
vi.mock('../../daemon/providers/lifecycle/daemon-provider-state', () => ({
  disconnectDaemon: async () => {},
  shutdownDaemon: async () => {}
}))
vi.mock('../../provider-relay/app-provider-relays', () => ({
  beginProviderRelayQuit: () => {},
  providerRelayDetachesSettled: async () => {}
}))
vi.mock('../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime', () => ({
  shutdownPairedRuntimeBrowserClientHosts: async () => {}
}))
vi.mock('../../ports/paired-forwards/paired-port-forwards', () => ({
  closeAllPairedPortForwards: async () => {}
}))
// Same for install and the profile switch: nothing here installs leave lines, runs ref
// maintenance or history GC, or transfers a project between profiles.
vi.mock('../../external-conversations/external-conversation-leave-lines', () => ({
  installedLeaveLines: () => null
}))
vi.mock('../../git/refs/maintenance/local-repo-ref-maintenance', () => ({
  awaitPackedRefsLockRelease: async () => {}
}))
vi.mock('../../pty/history/terminal-history-gc', () => ({ cancelHistoryGc: () => {} }))
vi.mock('../../orca-profiles/project-transfer/profile-project-transfer', () => ({}))
vi.mock('../../orca-profiles/project-transfer/profile-active-transfer', () => ({}))
vi.mock('../../orca-profiles/catalog/profile-project-presence', () => ({}))

let wire: FakeConnectorCloud
let seam: ReturnType<typeof fakeSeam>

beforeEach(() => {
  vi.resetModules()
  fixture.userDataPath = mkdtempSync(join(tmpdir(), 'orca-cloud-quit-'))
  fixture.connector = null
  fixture.account = 'ada'
  fixture.pollSignal = null
  fixture.sharesStopped = false
  fixture.hookUpdates = true
  fixture.awake = true
  fixture.saved = false
  fixture.relayStops = 0
  wire = new FakeConnectorCloud()
  wire.forced.set('/quit-control', { status: 200, body: { live: true } })
  seam = fakeSeam()
})

afterEach(() => {
  seam.disable()
  vi.useRealTimers()
  fixture.app.removeAllListeners()
  fixture.ipcMain.removeAllListeners()
  fixture.handlers.clear()
  rmSync(fixture.userDataPath, { force: true, recursive: true })
  vi.restoreAllMocks()
})

async function install() {
  const { installMainProcessConnectorCloud } = await import('./main-process-connector-startup')
  const { fenceMainProcessCloudOnQuit } = await import('./cloud-lifecycle')
  const { startMainProcessRelayService } = await import('./main-process-relay-startup')
  const { mainProcessState: state } = await import('../main-process-state')
  const { installMainProcessQuitHandlers } = await import('../quit/main-process-quit')
  const window = new EventEmitter()
  const webContents = Object.assign(new EventEmitter(), {
    id: 7,
    send: vi.fn(),
    isDestroyed: () => false
  })
  Object.assign(window, { webContents, isDestroyed: () => false })
  const disposeClose = installMainWindowCloseLifecycle({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the close lifecycle uses the fake window events.
    mainWindow: window as unknown as BrowserWindow,
    rendererWebContentsId: webContents.id,
    nativeSettings: null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these methods are used along the exercised path.
    focus: { isRendererProcessGone: () => false } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake stands in for bounds persistence.
    state: { freezeBoundsOnQuit: () => {}, resumeBoundsPersistence: () => {} } as never,
    opts: {
      getIsQuitting: () => state.isQuitting,
      onQuitAborted: () => {
        state.isQuitting = false
      }
    }
  }).dispose
  installMainProcessQuitHandlers()
  await (await import('../../runtime/construction/bot-subsystems-slot')).loadBotSubsystems()
  installMainProcessConnectorCloud(false)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay fixture reads only its install predicate.
  startMainProcessRelayService({} as never)
  const connector = fixture.connector!
  connector.connect()
  await vi.waitFor(() => expect(wire.requestsTo(CONNECTOR_PATHS.poll)).toHaveLength(1))
  return {
    connector,
    fenceMainProcessCloudOnQuit,
    disposeClose,
    state,
    window,
    webContents,
    probe: () => connector.call('/quit-control', undefined, z.object({ live: z.literal(true) }))
  }
}

it('connects a connector deferred until the bot subsystems load, and installs none once quit fenced', async () => {
  const { installMainProcessConnectorCloud, connectMainProcessConnectorCloud } =
    await import('./main-process-connector-startup')
  const { loadBotSubsystems } = await import('../../runtime/construction/bot-subsystems-slot')
  installMainProcessConnectorCloud(false)
  connectMainProcessConnectorCloud()
  expect(fixture.connector).toBeNull()
  await loadBotSubsystems()
  await vi.waitFor(() => expect(wire.requestsTo(CONNECTOR_PATHS.poll)).toHaveLength(1))

  vi.resetModules()
  fixture.connector = null
  const startup = await import('./main-process-connector-startup')
  const { fenceMainProcessCloudOnQuit } = await import('./cloud-lifecycle')
  const slot = await import('../../runtime/construction/bot-subsystems-slot')
  startup.installMainProcessConnectorCloud(false)
  startup.connectMainProcessConnectorCloud()
  fenceMainProcessCloudOnQuit()
  await slot.loadBotSubsystems()
  expect(fixture.connector).toBeNull()
})

it('keeps cloud and agent services through a quit veto and saves after a stop throws on update quit', async () => {
  const { window, webContents, disposeClose, connector, probe } = await install()
  try {
    fixture.app.quit()
    window.emit('close', { preventDefault: () => {} })
    const [, request] = webContents.send.mock.calls.find(
      ([channel]) => channel === 'window:close-requested'
    )!
    expect(request.isQuitting).toBe(true)
    expect(connector.knownAccount()).toBe('ada')
    expect(await probe()).toMatchObject({ ok: true, value: { live: true } })
    fixture.ipcMain.emit(
      'window:close-request-received',
      { sender: webContents },
      request.requestId
    )
    fixture.ipcMain.emit('window:close-cancelled', { sender: webContents })
    expect(fixture).toMatchObject({
      sharesStopped: false,
      relayStops: 0,
      hookUpdates: true,
      awake: true
    })
    expect(fixture.pollSignal?.aborted).toBe(false)

    const { registerUpdaterService } = await import('../../updater/updater-service-slot')
    registerUpdaterService({
      getUpdateStatus: () => ({ state: 'idle' }),
      isQuittingForUpdate: () => true,
      isNativeUpdateInstallUnderWay: () => true,
      applyTeamPolicyBeforeQuit: () => {},
      applyAutomaticUpdatesSetting: () => {}
    })
    fixture.app.quit()
    expect(fixture.relay?.isFenced()).toBe(false)
    expect(wire.hellos).toHaveLength(1)
    const { structuredAgentSessionTeardownTrigger } =
      await import('../../runtime/agent-session/installation/structured-agent-session-runtime-teardown')
    const finished = once(fixture.app, 'before-quit')
    fixture.app.emit('will-quit', { preventDefault: () => {} })
    expect(fixture).toMatchObject({
      sharesStopped: true,
      relayStops: 1,
      hookUpdates: false,
      awake: false
    })
    expect(fixture.pollSignal?.aborted).toBe(true)
    expect(fixture.relay?.isFenced()).toBe(true)
    expect(connector.knownAccount()).toBeNull()
    expect(await probe()).toMatchObject({ ok: false })
    await finished
    expect(fixture.saved).toBe(true)
    expect(structuredAgentSessionTeardownTrigger()).toBe('update')
    fixture.app.emit('will-quit', { preventDefault: () => {} })
    expect(fixture.relayStops).toBe(1)
  } finally {
    disposeClose()
  }
})

it('keeps a switched profile fenced when unload is vetoed after restart-committed', async () => {
  const { webContents, disposeClose, connector, probe, fenceMainProcessCloudOnQuit, state } =
    await install()
  const { registerOrcaProfileActionHandlers } =
    await import('../../ipc/profiles/orca-profile-action-handlers')
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  try {
    let profileAtPreservation: string | null = null
    let accountAtPreservation: string | null = 'ada'
    registerOrcaProfileActionHandlers(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch only hands the store to the mocked persistence boundary.
      state.store as Store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch does not use account actions.
      {} as OrcaAccountService,
      {
        onRelaunchCommitted: () => {
          state.isQuitting = true
          fenceMainProcessCloudOnQuit()
        },
        onBeforeRelaunch: () => {
          profileAtPreservation = fixture.account
          accountAtPreservation = connector.knownAccount()
        }
      }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only reads sender.isDestroyed and sender.send.
    const event = { sender: webContents } as unknown as IpcMainInvokeEvent
    await fixture.handlers.get('orcaProfiles:switch')!(event, { profileId: 'next' })
    expect(profileAtPreservation).toBe('next')
    expect(accountAtPreservation).toBeNull()
    expect(webContents.send).toHaveBeenCalledWith('app:restart-committed')
    const requestedQuit = vi.fn()
    fixture.app.once('before-quit', requestedQuit)
    await vi.advanceTimersByTimeAsync(150)
    expect(requestedQuit).toHaveBeenCalledOnce()
    webContents.emit('will-prevent-unload')
    expect(state.isQuitting).toBe(false)
    expect(connector.status()).toBe('unreachable')
    expect(await probe()).toMatchObject({ ok: false })
    expect(fixture.relay?.isFenced()).toBe(true)
  } finally {
    disposeClose()
  }
})
