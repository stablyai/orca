import { registerDesktopReceipts } from '../settings/desktop-cli-receipts'
import { registerAgentCliAutoUpdate } from '../settings/agent-cli-auto-update'
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { hasFullTrustWindow, windowOfSender } from '../../window/app-window-registry'
import { flushStartedBrowserSessionCookiesBeforeExit } from '../../browser/loaded-browser-singletons'
import { registerAppHandlers } from '../app'
import { registerBunAotRuntimeHandlers } from '../bun-aot-runtime'
import { registerWslDistroUnregisteredHandler } from '../wsl/wsl-distro-unregistered-handler'
import { canCreateWslHostService } from '../wsl/wsl-host-service-availability'
import { registerNonWindowsWslIpcStubs } from '../wsl/non-windows-wsl-ipc-stubs'
import { installProjectRuntimeGitRouter } from '../../workspaces/execution-host/project-runtime-git-router'
import type { Store } from '../../persistence/loading-store/store'
import { resolveDesktopAuthorizedPath } from '../../filesystem/access/local-file-access-resolution'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { StatsCollector } from '../../stats/collector'
import { registerFilesystemHandlers } from '../filesystem/filesystem'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { registerFilesystemWatcherHandlers } from '../filesystem/watchers/filesystem-watcher-handlers'
import { registerGitHubHandlers } from '../source-control/github'
import { registerLazyGitLabHandlers } from '../source-control/lazy-gitlab-handlers'
import { registerLazyLinearHandlers } from '../linear/lazy-linear-handlers'
import { registerLazyJiraHandlers } from '../jira/lazy-jira-handlers'
import { registerLazyAzureDevOpsBoardsHandlers } from '../lazy-azure-devops-boards-handlers'
import { registerLazyCrashReportingHandlers } from '../crash-reporting/lazy-crash-reporting-handlers'
import { registerLazyRateLimitHandlers } from '../lazy-rate-limits-handlers'
import { registerRuntimeHandlers } from '../runtime'
import { registerRuntimeHostHandlers } from './runtime-host-handler-registration'
import { registerLazyEphemeralVmHandlers } from '../ephemeral-vm/lazy-ephemeral-vm-handlers'
import { registerLazyAiVaultHandlers } from '../ai-vault/lazy-ai-vault-handlers'
import {
  folderWorkspacePathsFromList,
  taskFolderRootsFromStore
} from '../../ai-vault/discovery/ai-vault-session-sources-registry'
import { registerLazyNativeChatHandlers } from '../lazy-native-chat-handlers'
import { registerLazyNativeChatFrameCaptureHandler } from '../../window/capture/lazy-native-chat-frame-capture'
import { settleWithinMs } from '../../startup/quit/quit-teardown-deadline'
import { WILL_QUIT_TEARDOWN_DEADLINE_MS } from '#shared/app-lifecycle/shutdown/quit-teardown-deadline'
import { registerNotificationHandlers } from '../notifications/notifications'
import { registerLazyBrowserHubHandlers } from '../browser/lazy-browser-hub-ipc'
import { registerSessionHandlers } from '../session'
import { registerSettingsHandlers } from '../settings/settings'
import { installFloatingWorkspaceKeybindingSync } from '../../keybindings/floating-workspace-keybinding-sync'
import {
  registerLazySkillDeleteIpcHandlers,
  registerLazySkillsHandlers
} from '../skills/lazy-skills-handlers'
import { registerLazyWorkspacePortHandlers } from '../ports/lazy-workspace-ports-handlers'
import { registerLazyAutomationHandlers } from '../lazy-automations-handlers'
import { registerLazyKeybindingHandlers } from '../lazy-keybindings-handlers'
import { registerTelemetryHandlers } from '../telemetry'
import { isTrustedBrowserRenderer } from '../browser/browser-renderer-trust'
import { registerLazyPluginHandlers } from '../plugins/lazy-plugins-ipc'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import { isFullTrustUIRenderer, isFullTrustUIRendererMainFrame, registerUIHandlers } from '../ui'
import { registerLazyEmulatorHandlers } from '../emulator/lazy-emulator-handlers'
import { registerDictationScreenAwakeHandler } from '../dictation-screen-awake'
import { registerLazySpeechHandlers } from '../lazy-speech-handlers'
import { scheduleProfileRelaunch } from '../profiles/orca-profile-relaunch'
import { registerDesktopOrcaProfileHandlers } from '../profiles/orca-profiles'
import { registerLazyCodexAccountHandlers } from '../accounts/lazy-codex-accounts-handlers'
import { registerAgentHookHandlers } from '../agent-hooks/agent-hooks'
import { tagAgentStatusSnapshotForSender } from '../runtime-client/backend-core-ipc-forwarding'
import { getPtyIdForPaneKey } from '../../pty/pane/key-state'
import { registerLazyClaudeAccountHandlers } from '../accounts/lazy-claude-accounts-handlers'
import { registerUpdaterHandlers } from '../../updater/lifecycle/updater-ipc-handlers'
import { isHostWindowDocument } from '../runtime-environments/host-window-document'
import { registerLazyClipboardHandlers } from '../../window/clipboard/lazy-clipboard-ipc-handlers'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexAccountService } from '../../codex-accounts/service'
import type { ClaudeAccountService } from '../../claude-accounts/service'
import type { AutomationService } from '../../automations/automation-service'
import type { AgentAwakeService } from '../../power/agent-awake-service'
import type { CrashReportStore } from '../../crash-reporting/reports/crash-report-store'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import type { PluginService } from '../../plugins/plugin-service'
import type { PluginMarketplaceHandlerServicesSource } from '../plugins/lazy-plugin-marketplaces-ipc'
import {
  closeNotificationDismissalsBeforeRelaunch,
  type CoreHandlerLifecycleOptions
} from './core-handler-lifecycle'
import { registerLazyRareIpcHandlers } from './lazy-rare-ipc-handlers'
import { registerLazyAccountAndDiagnosticIpcHandlers } from './lazy-account-and-diagnostic-ipc-handlers'
import { registerLazySecondaryIpcHandlers } from './lazy-secondary-ipc-handlers'
import { registerLazySetupIpcHandlers } from './lazy-setup-ipc-handlers'

let registration: Promise<void> | null = null

type CoreHandlerServices = {
  store: Store
  runtime: OrcaRuntimeService
  stats: StatsCollector
  codexAccounts: CodexAccountService
  claudeAccounts: ClaudeAccountService
  rateLimits: RateLimitService
  automations?: Pick<AutomationService, 'externalProbePriority'>
  commitMessageAgentEnv?: CommitMessageAgentEnvironmentResolvers
  agentAwakeService?: AgentAwakeService
  crashReports?: CrashReportStore
  keybindings?: KeybindingService
  lifecycleOptions?: CoreHandlerLifecycleOptions
  pluginService?: PluginService
  marketplaceServices?: PluginMarketplaceHandlerServicesSource
}

export async function registerCoreHandlers({
  store,
  runtime,
  stats,
  codexAccounts,
  claudeAccounts,
  rateLimits,
  automations,
  commitMessageAgentEnv,
  agentAwakeService,
  crashReports,
  keybindings,
  lifecycleOptions = {},
  pluginService,
  marketplaceServices
}: CoreHandlerServices): Promise<void> {
  const { rendererCheckpoint } = lifecycleOptions
  if (!rendererCheckpoint) {
    throw new Error('Renderer shutdown checkpoint must be composed before core handlers')
  }
  return (registration ??= (async () => {
    registerAppHandlers(store, {
      rendererCheckpoint,
      onBeforeRelaunch: lifecycleOptions.onBeforeRelaunch,
      onRelaunchCommitted: lifecycleOptions.onRelaunchCommitted,
      onQuit: lifecycleOptions.onQuit,
      // Restart/profile switching closes these through will-quit; this callback covers relaunch exit.
      onBeforeRelaunchExit: async () => {
        // Settle both first: a failed dismissal close must not cut the cookie save short.
        const [dismissals] = await Promise.allSettled([
          closeNotificationDismissalsBeforeRelaunch(runtime),
          flushStartedBrowserSessionCookiesBeforeExit(),
          settleWithinMs(
            lifecycleOptions.getPluginService?.()?.closeConnections() ?? Promise.resolve(),
            WILL_QUIT_TEARDOWN_DEADLINE_MS
          )
        ])
        if (dismissals.status === 'rejected') {
          throw dismissals.reason
        }
      }
    })
    registerBunAotRuntimeHandlers(
      store,
      {
        handle(channel, handler) {
          ipcMain.handle(channel, (event) => {
            if (!isFullTrustUIRenderer(event.sender)) {
              throw new Error('Unauthorized renderer')
            }
            return handler(event)
          })
        }
      },
      sendToAllFullWindows
    )
    registerWslDistroUnregisteredHandler(ipcMain)
    registerLazyRareIpcHandlers(store)
    registerLazySetupIpcHandlers(store, codexAccounts, keybindings)
    registerLazyCodexAccountHandlers(codexAccounts, () => store.getSettings())
    registerAgentHookHandlers(ipcMain, runtime, {
      getPtyIdForPaneKey,
      restartOffers: runtime.parts.recovery.terminalWorkerRestartOffers,
      tagSnapshot: (entries, event) => tagAgentStatusSnapshotForSender(entries, event?.sender)
    })
    registerLazyClaudeAccountHandlers(claudeAccounts, (change, held) =>
      runtime.parts.usageLimits.moveRunningClaudePanes(change, held)
    )
    registerLazyAccountAndDiagnosticIpcHandlers(rateLimits)
    registerLazyRateLimitHandlers(rateLimits, codexAccounts, () => store.getSettings())
    registerGitHubHandlers(store, stats, runtime.parts.events)
    registerLazyGitLabHandlers(store)
    registerLazySecondaryIpcHandlers(store, stats, runtime, keybindings)
    registerLazyLinearHandlers()
    registerLazyJiraHandlers(store, commitMessageAgentEnv)
    registerLazyAzureDevOpsBoardsHandlers(store)
    if (crashReports) {
      registerLazyCrashReportingHandlers(crashReports)
    }
    registerNotificationHandlers(store, runtime)
    registerSettingsHandlers(store, agentAwakeService)
    app.once('will-quit', registerAgentCliAutoUpdate(runtime, store, ipcMain))
    registerDesktopReceipts(runtime)
    registerLazySkillsHandlers(store, runtime)
    registerLazySkillDeleteIpcHandlers(store, runtime)
    if (automations) {
      registerLazyAutomationHandlers(store, automations)
    }
    const resolvePluginService = (): PluginService | undefined =>
      lifecycleOptions.getPluginService?.() ?? pluginService
    if (keybindings) {
      registerLazyKeybindingHandlers(keybindings, () => {
        void resolvePluginService()?.reconcileActivationState()
      })
      // Registration runs once per app; quitting stops the listener with the store it watches.
      app.once(
        'will-quit',
        installFloatingWorkspaceKeybindingSync({
          store,
          keybindings,
          onChanged: () => resolvePluginService()?.reconcileActivationState()
        })
      )
    }
    if (pluginService || lifecycleOptions.ensurePluginsInitialized) {
      registerLazyPluginHandlers({
        ipc: ipcMain,
        getUserDataPath: () => app.getPath('userData'),
        getAppVersion: () => app.getVersion(),
        loadFrameHost: () =>
          import('../../plugins/panels/guest-isolation/plugin-frame-guest-sessions'),
        store,
        getPluginService: resolvePluginService,
        isPluginInitializationInFlight: lifecycleOptions.isPluginInitializationInFlight,
        ensurePluginsInitialized: lifecycleOptions.ensurePluginsInitialized,
        marketplaceServices,
        onPluginsInitialized: lifecycleOptions.onPluginsInitialized
      })
    }
    registerTelemetryHandlers(store, {
      registrar: ipcMain,
      isTrustedRenderer: isTrustedBrowserRenderer,
      isSenderWindowVisible: (sender) => {
        const win = BrowserWindow.fromWebContents(sender)
        return Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized())
      },
      loadHasInstalledBrowserExtensions: async () => {
        const { getBrowserExtensionInstallStore } =
          await import('../../browser/extensions/installation/browser-extension-install-store')
        return () => getBrowserExtensionInstallStore().list().length > 0
      }
    })
    const orcaAccount = lifecycleOptions.orcaAccount
    if (!orcaAccount) {
      throw new Error('Orca account service must be initialized before core handlers')
    }
    registerDesktopOrcaProfileHandlers(ipcMain, orcaAccount, isFullTrustUIRendererMainFrame, {
      store,
      scheduleProfileRelaunch,
      onBeforeRelaunch: lifecycleOptions.onBeforeRelaunch,
      onRelaunchCommitted: lifecycleOptions.onRelaunchCommitted
    })
    registerLazyBrowserHubHandlers((hub, registrar) => {
      hub.setAgentBrowserBridgeRef(runtime.parts.browser.getAgentBrowserBridge())
      hub.registerBrowserHandlers(store, registrar)
    })
    registerSessionHandlers(store, runtime, ipcMain, (event: IpcMainInvokeEvent) => {
      const sender = event?.sender ? windowOfSender(event.sender) : null
      if (sender) {
        return sender.trust === 'full'
          ? {
              windowKey: sender.windowKey,
              windowKind: sender.kind,
              webContentsId: sender.webContentsId
            }
          : null
      }
      return hasFullTrustWindow()
        ? null
        : {
            windowKey: MAIN_WINDOW_KEY,
            ...(typeof event?.sender?.id === 'number' ? { webContentsId: event.sender.id } : {})
          }
    })
    registerUIHandlers(store)
    registerLazyEmulatorHandlers(
      (id) => runtime.parts.browser.getEmulatorBridge()?.getIosVideoStreamUrl(id),
      (url) => runtime.parts.browser.getEmulatorBridge()?.getIosDeviceForStreamUrl(url),
      () => store.getSettings().mobileEmulatorAndroidClipboardSync !== false,
      () => store.getSettings().mobileEmulatorIosClipboardSync === true,
      (stop) =>
        store.onSettingsChanged((updates) => {
          if (
            'mobileEmulatorIosClipboardSync' in updates &&
            updates.mobileEmulatorIosClipboardSync !== true
          ) {
            stop()
          }
        })
    )
    registerLazyWorkspacePortHandlers(store, ipcMain)
    registerFilesystemHandlers(store, commitMessageAgentEnv, (path) =>
      runtime.parts.workspaces.beforeEditorSave(path)
    )
    registerFilesystemWatcherHandlers()
    registerRuntimeHandlers(runtime)
    const hostsReady = registerRuntimeHostHandlers(
      store,
      () => runtime.parts.bots.getConnectorCloud()?.knownAccount() ?? null,
      lifecycleOptions.hostInitialization,
      (environmentId) =>
        runtime.parts.layout.remoteServerLayouts.isPureClientOrFrozen(environmentId)
    )
    if (process.platform === 'win32' || canCreateWslHostService()) {
      const [
        { registerWslMoveWiring },
        { wslMoveMainPorts },
        { registerLazyWslDriveProjectHandlers }
      ] = await Promise.all([
        import('../wsl/wsl-move-driver-wiring'),
        import('../wsl/wsl-move-main-ports'),
        import('../wsl/lazy-wsl-drive-project-handlers')
      ])
      const ports = wslMoveMainPorts()
      registerWslMoveWiring(
        store,
        runtime,
        {
          list: () => lifecycleOptions.getPairedDevices?.() ?? null,
          settled: () => lifecycleOptions.pairedDevicesSettled?.() ?? false
        },
        ports
      )
      registerLazyWslDriveProjectHandlers(store, runtime, ports)
    } else {
      registerNonWindowsWslIpcStubs()
    }
    installProjectRuntimeGitRouter(store)
    registerLazyEphemeralVmHandlers(store, ipcMain, {
      getPluginService: resolvePluginService,
      ensurePluginsInitialized: lifecycleOptions.ensurePluginsInitialized
    })
    // Session history and terminal resume are not chats; skip booting an empty chat journal host.
    const ensureStructuredSessionOwnership = async () => {
      const { ensurePersistedStructuredAgentSessionHostUnlessRefused } =
        await import('../../runtime/agent-session/installation/structured-agent-session-host-refusal')
      return ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
        runtime.parts.chatHost.ensureStructuredAgentSessionHost()
      )
    }
    registerLazyAiVaultHandlers({
      ensureStructuredSessionOwnership,
      getAdditionalCodexHomePaths: lifecycleOptions.getAdditionalAiVaultCodexHomePaths,
      getFolderWorkspacePathsById: () => folderWorkspacePathsFromList(store.getFolderWorkspaces()),
      getTaskFolderRootsByWorkspaceId: () => taskFolderRootsFromStore(store),
      prepareSessionResume: lifecycleOptions.prepareAiVaultSessionResume
    })
    registerLazyNativeChatHandlers(ipcMain)
    registerLazyNativeChatFrameCaptureHandler()
    registerLazyClipboardHandlers((path) => resolveDesktopAuthorizedPath(path, store), {
      isHostWindowDocument,
      localChatAttachmentStore: async () => {
        const [
          { ensureStructuredAgentSessionHostUnlessRefused },
          { getAgentSessionAttachmentStore }
        ] = await Promise.all([
          import('../../runtime/agent-session/installation/structured-agent-session-host-refusal'),
          import('../../native-chat/agent-session-attachments/agent-session-attachment-store-registry')
        ])
        await ensureStructuredAgentSessionHostUnlessRefused(() =>
          runtime.parts.chatHost.ensureStructuredAgentSessionHost()
        )
        return getAgentSessionAttachmentStore()
      }
    })
    registerUpdaterHandlers()
    registerLazySpeechHandlers(store, commitMessageAgentEnv)
    registerDictationScreenAwakeHandler()
    void hostsReady.catch((error: unknown) =>
      console.warn('[startup] Host initialization failed:', error)
    )
    if (!lifecycleOptions.deferHostInitialization) {
      await hostsReady
    }
  })())
}
