import type { BrowserWindow } from 'electron'
import { broadcastCodexPendingLoginUrl } from '../../ipc/accounts/codex-pending-login-url-broadcast'
import { openAccountSignInLink } from '../../ipc/accounts/account-sign-in-link-opener'
import { registerCoreHandlers } from '../../ipc/register-core-handlers/register-core-handlers'
import { attachMainWindowServices } from '../../window/attach-main-window-services'
import { initTccPromptNotice } from '../../macos-permissions/macos-tcc-prompt-notice'
import { fenceMainProcessCloudOnQuit } from '../cloud-startup/cloud-lifecycle'
import { mainProcessState as state } from '../main-process-state'
import { isFullTrustWindowSender, mainWindow } from '../../window/app-window-registry'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import { emitPluginWorktreeLifecycle } from '../pty-startup/main-process-pty-startup'
import { prepareCodexRuntimeHomeForLaunch } from '../agent-accounts/codex-launch-preparation'
import { resolveHostAgentBaseEnvironment } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { isRecoveryReloadInFlight } from './main-window-lifecycle-flags'
import { quitFromUserCommand } from './main-window-actions'

let attachmentTail: Promise<void> = Promise.resolve()

export function attachMainWindowCoreServices(
  window: BrowserWindow,
  deps: {
    hostInitialization: Promise<void>
    markExpectedRendererReload: (webContentsId: number) => void
    recordRendererReload: (ignoreCache: boolean) => void
  }
): Promise<void> {
  const attachment = attachmentTail.then(() => installMainWindowCoreServices(window, deps))
  attachmentTail = attachment.catch(() => {})
  return attachment
}

async function installMainWindowCoreServices(
  window: BrowserWindow,
  deps: {
    hostInitialization: Promise<void>
    markExpectedRendererReload: (webContentsId: number) => void
    recordRendererReload: (ignoreCache: boolean) => void
  }
): Promise<void> {
  if (window.isDestroyed() || mainWindow() !== window || state.isQuitting) {
    throw new Error('Main window closed while preparing services')
  }
  const store = state.store
  const nativeSettings = state.nativeSettings
  const runtime = state.core.runtime
  const stats = state.core.stats
  const accounts = state.core.providerAccounts
  const automations = state.core.automations
  const keybindings = state.core.keybindings
  const orcaAccount = state.core.orcaAccount
  if (
    !store ||
    !nativeSettings ||
    !runtime ||
    !stats ||
    !accounts ||
    !automations ||
    !keybindings ||
    !orcaAccount
  ) {
    throw new Error('Main window services must be initialized before attaching')
  }
  const detachSignIn = accounts.whenLoaded(({ codexAccounts, claudeAccounts }) => {
    codexAccounts.onPendingLoginUrlChanged(broadcastCodexPendingLoginUrl)
    codexAccounts.setWslLoginUrlOpener((url) => openAccountSignInLink('codex', url))
    claudeAccounts.setWslSignInLinkOpener((url) => openAccountSignInLink('claude', url))
  })
  window.once('closed', detachSignIn)
  await registerCoreHandlers(
    store,
    runtime,
    stats,
    async () => (await accounts.load()).codexAccounts,
    async () => (await accounts.load()).claudeAccounts,
    async () => (await accounts.load()).rateLimits,
    automations,
    {
      prepareForCodexLaunch: prepareCodexRuntimeHomeForLaunch,
      prepareForClaudeLaunch: accounts.prepareClaudeAuth,
      resolveBaseEnvironment: () => resolveHostAgentBaseEnvironment(store.getSettings())
    },
    state.agentAwakeService ?? undefined,
    state.crashReports ?? undefined,
    keybindings,
    {
      deferHostInitialization: true,
      hostInitialization: deps.hostInitialization,
      getAdditionalAiVaultCodexHomePaths: accounts.discoveryHomes,
      prepareAiVaultSessionResume: async (args) => {
        const [
          { prepareCodexAiVaultSessionResume },
          { resolveHostCodexSessionSourceHome },
          { prepareCodexPinnedLaunchHome }
        ] = await Promise.all([
          import('../../codex/history/resume/codex-ai-vault-session-resume'),
          import('../../codex/history/rollouts/codex-session-source-home'),
          import('../agent-accounts/codex-session-resume-launch')
        ])
        return prepareCodexAiVaultSessionResume(args, {
          runtimeHome: (await accounts.load()).codexRuntimeHome,
          systemCodexHomePath: resolveHostCodexSessionSourceHome(store.getSettings()),
          preparePinnedLaunchHome: (home) => prepareCodexPinnedLaunchHome(home)
        })
      },
      onRelaunchCommitted: () => {
        state.isQuitting = true
        fenceMainProcessCloudOnQuit()
      },
      onBeforeRelaunch: async () => {
        const { preserveAgentAuthBeforeRestart } =
          await import('../../providers/accounts/agent-auth-restart-preservation')
        await Promise.all([
          preserveAgentAuthBeforeRestart({
            codexRuntimeHome: accounts.current?.codexRuntimeHome,
            store
          }),
          state.core.runtime?.bots.slackIcons.shownRecords.finalSave()
        ])
      },
      onQuit: quitFromUserCommand,
      orcaAccount,
      rendererCheckpoint: state.core.rendererCheckpoint ?? undefined,
      getPluginService: () => state.core.pluginService,
      isPluginInitializationInFlight: () => Boolean(state.core.pendingPluginInitialization),
      ensurePluginsInitialized: state.core.ensurePluginsInitialized ?? undefined,
      onPluginsInitialized: (listener) => {
        state.core.onPluginsInitialized = listener
      }
    },
    state.core.pluginService ?? undefined,
    state.core.ensurePluginMarketplaceServices || state.core.ensurePluginsInitialized
      ? {
          load: async () => {
            if (
              !state.core.ensurePluginMarketplaceServices &&
              state.core.ensurePluginsInitialized
            ) {
              await state.core.ensurePluginsInitialized()
            }
            const ensure = state.core.ensurePluginMarketplaceServices
            if (!ensure) {
              throw new Error('Plugin marketplace services are not available')
            }
            return ensure()
          },
          getAutoUpdateState: () =>
            state.core.pluginAutoUpdater?.getState() ?? { updated: {}, needsReview: {} },
          takeUpdateReviewNotices: () =>
            state.core.pluginUpdateReviewNotices?.take() ?? Promise.resolve([]),
          getInstallCounts: () =>
            state.core.pluginInstallStatsService?.getInstallCounts() ?? Promise.resolve({})
        }
      : undefined
  )
  if (window.isDestroyed() || mainWindow() !== window || state.isQuitting) {
    throw new Error('Main window closed while preparing services')
  }
  automations.start()
  await attachMainWindowServices(
    window,
    store,
    nativeSettings,
    runtime,
    prepareCodexRuntimeHomeForLaunch,
    accounts.prepareClaudeAuth,
    {
      prepareCodexSessionResume: async (...args) => {
        const { prepareCodexSessionResumeForLaunch } =
          await import('../agent-accounts/codex-session-resume-launch')
        return prepareCodexSessionResumeForLaunch(...args)
      },
      deferSshInitialization: true,
      hostInitialization: deps.hostInitialization,
      awaitLocalPtyStartup: () => state.localPtyStartupReady,
      awaitLocalPtyProviderStartup: () => state.localPtyProviderStartupReady,
      onBeforeRendererReload: ({ ignoreCache, webContentsId }) => {
        if (isFullTrustWindowSender({ id: webContentsId, isDestroyed: () => false })) {
          deps.markExpectedRendererReload(webContentsId)
        }
        deps.recordRendererReload(ignoreCache)
      },
      // Recovery did-finish-load must skip orphan sweeping to preserve live PTYs (#5787).
      isRecoveryReloadInFlight,
      onCodexHomePtySpawned: accounts.onCodexHomePtySpawned,
      onPtyExit: accounts.onPtyExit,
      onBeforeUpdateQuit: async () => {
        const { preserveStateBeforeUpdateRestart } =
          await import('../../core-desktop/update-restart-preservation')
        return preserveStateBeforeUpdateRestart({
          codexRuntimeHome: accounts.current?.codexRuntimeHome,
          store
        })
      },
      onBeforeUpdateQuitFailure: 'abort',
      isServeMode: state.isServeMode,
      onWorktreeLifecycle: emitPluginWorktreeLifecycle
    }
  )
  if (window.isDestroyed() || mainWindow() !== window || state.isQuitting) {
    throw new Error('Main window closed while preparing services')
  }
  // Attach durable diagnostic pulls now, defer process launch past first paint.
  initTccPromptNotice(window, { deferWatchUntilReadyToShow: true })
  const detach = accounts.whenLoaded(({ rateLimits }) => {
    if (!window.isDestroyed() && mainWindow() === window) {
      rateLimits.attach(window, (rateLimitState) => {
        sendToAllFullWindows('rateLimits:update', rateLimitState)
      })
    }
  })
  window.once('closed', detach)
}
