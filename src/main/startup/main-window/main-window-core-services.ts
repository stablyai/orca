import { app, type BrowserWindow } from 'electron'
import { registerAgentApiKeyHandlers } from '../../agent-api-keys/agent-api-key-ipc'
import {
  getCloudWorkspacesService,
  registerCloudWorkspacesHandlers
} from '../../ipc/cloud-workspaces'
import { installCloudPairingRecovery } from '../../cloud-workspaces/cloud-pairing-recovery-install'
import { registerCloudApiHandlers } from '../../cloud-api/cloud-api-ipc'
import { registerCloudSecretsHandlers } from '../../cloud-secrets/cloud-secrets-ipc'
import { registerCloudBotsHandlers } from '../../cloud-bots/cloud-bots-ipc'
import { registerOrcaCloudAgentsHandlers } from '../../orca-cloud-agents/orca-cloud-agents-ipc'
import { registerSshAgentSignInHandlers } from '../../ssh/agent-sign-in/ssh-agent-sign-in-ipc'
import { registerCoreHandlers } from '../../ipc/register-core-handlers/register-core-handlers'
import { attachMainWindowServices } from '../../window/attach-main-window-services'
import { initTccPromptNotice } from '../../macos-permissions/macos-tcc-prompt-notice'
import { fenceMainProcessCloudOnQuit } from '../cloud-startup/main-process-connector-startup'
import { mainProcessState as state } from '../main-process-state'
import {
  emitPluginWorktreeLifecycle,
  handleCodexHomePtySpawned,
  handlePtyExit
} from '../pty-startup/main-process-pty-startup'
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
  if (window.isDestroyed() || state.mainWindow !== window || state.isQuitting) {
    throw new Error('Main window closed while preparing services')
  }
  const store = state.store
  const nativeSettings = state.nativeSettings
  const runtime = state.core.runtime
  const stats = state.core.stats
  const codexAccounts = state.core.codexAccounts
  const claudeAccounts = state.core.claudeAccounts
  const rateLimits = state.core.rateLimits
  const automations = state.core.automations
  const keybindings = state.core.keybindings
  const codexRuntimeHome = state.core.codexRuntimeHome
  const claudeRuntimeAuth = state.core.claudeRuntimeAuth
  const orcaAccount = state.core.orcaAccount
  if (
    !store ||
    !nativeSettings ||
    !runtime ||
    !stats ||
    !codexAccounts ||
    !claudeAccounts ||
    !rateLimits ||
    !automations ||
    !keybindings ||
    !codexRuntimeHome ||
    !claudeRuntimeAuth ||
    !orcaAccount
  ) {
    throw new Error('Main window services must be initialized before attaching')
  }
  registerAgentApiKeyHandlers(app.getPath('userData'))
  registerCloudWorkspacesHandlers({ removedServerStore: store })
  // A cloud workspace server that refuses this computer's pairing gets one fresh grant.
  installCloudPairingRecovery(getCloudWorkspacesService)
  registerCloudApiHandlers()
  registerCloudSecretsHandlers(app.getPath('userData'))
  registerCloudBotsHandlers(app.getPath('userData'))
  registerOrcaCloudAgentsHandlers(app.getPath('userData'))
  registerSshAgentSignInHandlers()
  await registerCoreHandlers(
    store,
    runtime,
    stats,
    codexAccounts,
    claudeAccounts,
    rateLimits,
    window.webContents.id,
    automations,
    {
      prepareForCodexLaunch: prepareCodexRuntimeHomeForLaunch,
      prepareForClaudeLaunch: (target) => claudeRuntimeAuth.prepareForClaudeLaunch(target),
      resolveBaseEnvironment: () => resolveHostAgentBaseEnvironment(store.getSettings())
    },
    state.agentAwakeService ?? undefined,
    state.crashReports ?? undefined,
    keybindings,
    {
      deferHostInitialization: true,
      hostInitialization: deps.hostInitialization,
      getAdditionalAiVaultCodexHomePaths: () =>
        codexRuntimeHome.getHostCodexHomePathsForSessionDiscovery(),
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
          runtimeHome: codexRuntimeHome,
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
          preserveAgentAuthBeforeRestart({ codexRuntimeHome, store }),
          state.core.runtime?.bots.slackIcons.shownRecords.finalSave()
        ])
      },
      onQuit: quitFromUserCommand,
      orcaAccount,
      rendererCheckpoint: state.core.rendererCheckpoint ?? undefined
    },
    state.core.pluginService ?? undefined,
    state.core.ensurePluginMarketplaceServices
      ? async () => {
          const ensure = state.core.ensurePluginMarketplaceServices
          if (!ensure) {
            throw new Error('Plugin marketplace services are not available')
          }
          const { marketplace, installer } = await ensure()
          return {
            marketplace,
            installer,
            ...(state.core.pluginAutoUpdater ? { autoUpdater: state.core.pluginAutoUpdater } : {}),
            ...(state.core.pluginInstallStatsService
              ? { installStats: state.core.pluginInstallStatsService }
              : {}),
            ...(state.core.pluginUpdateReviewNotices
              ? { reviewNotices: state.core.pluginUpdateReviewNotices }
              : {})
          }
        }
      : undefined
  )
  if (window.isDestroyed() || state.mainWindow !== window || state.isQuitting) {
    throw new Error('Main window closed while preparing services')
  }
  automations.start()
  await attachMainWindowServices(
    window,
    store,
    nativeSettings,
    runtime,
    prepareCodexRuntimeHomeForLaunch,
    (target) => claudeRuntimeAuth.prepareForClaudeLaunch(target),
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
        if (window.webContents.id === webContentsId) {
          deps.markExpectedRendererReload(webContentsId)
        }
        deps.recordRendererReload(ignoreCache)
      },
      // Recovery did-finish-load must skip orphan sweeping to preserve live PTYs (#5787).
      isRecoveryReloadInFlight,
      onCodexHomePtySpawned: handleCodexHomePtySpawned,
      onPtyExit: handlePtyExit,
      onBeforeUpdateQuit: async () => {
        const { preserveStateBeforeUpdateRestart } =
          await import('../../core-desktop/update-restart-preservation')
        return preserveStateBeforeUpdateRestart({ codexRuntimeHome, store })
      },
      onBeforeUpdateQuitFailure: 'abort',
      isServeMode: state.isServeMode,
      onWorktreeLifecycle: emitPluginWorktreeLifecycle
    }
  )
  if (window.isDestroyed() || state.mainWindow !== window || state.isQuitting) {
    throw new Error('Main window closed while preparing services')
  }
  // Attach durable diagnostic pulls now, defer process launch past first paint.
  initTccPromptNotice(window, { deferWatchUntilReadyToShow: true })
  rateLimits.attach(window)
}
