import type { PreloadApi } from '../../../preload/api-types'
import type { StatsSummary } from '../../../shared/diagnostics/process-stats-types'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { createWebE2EApi } from './preload-api/app/web-e2e-api'
import {
  createClaudeAccountsApi,
  createCodexAccountsApi,
  createCopilotAccountsApi,
  createCursorAccountsApi,
  createDeepSeekCredentialsApi,
  createGrokAccountsApi,
  createZcodePlanCredentialsApi,
  createOpenCodeGoCredentialsApi,
  createMiniMaxCredentialsApi
} from './preload-api/agents/web-agent-accounts-api'
import { createWebAgentStatusApi } from './preload-api/agents/web-agent-status-api'
import { createWebAiVaultApi } from './preload-api/agents/web-ai-vault-api'
import { createRuntimeUsageProviderApi } from '../runtime/usage-analytics/runtime-usage-provider-api'
import { createWebAppApi } from './preload-api/app/web-app-api'
import { createBrowserApi, createEmulatorApi } from './preload-api/browser/web-browser-api'
import { createCliApi } from './preload-api/host-capabilities/web-cli-api'
import { createWebDiagnosticsApi } from './preload-api/diagnostics/web-diagnostics-api'
import { withFallback } from './preload-api/web-fallback-api'
import { createFileApi } from './preload-api/filesystem/web-filesystem-api'
import { createWebExportApi } from './preload-api/filesystem/web-export-api'
import { createGitApi } from './preload-api/git/web-git-api'
import { createWebGithubCacheApi } from './preload-api/github/web-github-cache-api'
import { createGitHubApi } from './preload-api/github/web-github-api'
import { createGitLabApi } from './preload-api/gitlab/web-gitlab-api'
import { createRuntimeGiteaApi } from '@/runtime/repository-gitea/runtime-gitea-api'
import {
  createComputerUsePermissionsApi,
  createDeveloperPermissionsApi,
  createPreflightApi,
  createSkillsApi
} from './preload-api/host-capabilities/web-host-capability-api'
import { createWebKeybindingsApi } from './preload-api/keybindings/web-keybindings-api'
import { createMacosTccPromptsApi } from './preload-api/host-capabilities/web-macos-tcc-api'
import { createWebMobileApi } from './preload-api/host-capabilities/web-mobile-api'
import { createWebNativeChatApi } from './preload-api/agents/web-native-chat-api'
import { createNotificationsApi } from './preload-api/app/web-notifications-api'
import { createWebOnboardingApi } from './preload-api/app/web-onboarding-api'
import { createWebOrcaProfilesApi } from './preload-api/app/web-orca-profiles-api'
import { createWebPlatformApi } from './preload-api/host-capabilities/web-platform-api'
import { createWebPluginsApi } from './preload-api/host-capabilities/web-plugins-api'
import { createRateLimitsApi } from './preload-api/agents/web-rate-limits-api'
import { createReposApi } from './preload-api/workspaces/web-repositories-api'
import { createHooksApi, createRuntimeNamespaceApi } from './preload-api/web-review-api'
import { createWebJiraApi } from './preload-api/jira/web-jira-api'
import { callRuntimeResult } from './runtime/client/web-runtime-calls'
import { createWebRuntimeApi } from './preload-api/runtime/web-runtime-api'
import { createRuntimeEnvironmentsApi } from './preload-api/runtime/web-runtime-environments-api'
import { webRuntimeState } from './runtime/client/web-runtime-session'
import { createWebSettingsApi } from './preload-api/preferences/web-settings-api'
import { createShellApi } from './preload-api/browser/web-shell-api'
import { createWebSpeechApi } from './preload-api/agents/web-speech-api'
import { createWebStarNagApi } from './preload-api/app/web-star-nag-api'
import { createWebTelemetryApi } from './preload-api/diagnostics/web-telemetry-api'
import { createPtyApi, createSshApi } from './preload-api/host-capabilities/web-terminal-api'
import { createWebUiApi } from './preload-api/preferences/web-ui-api'
import { createUpdaterApi } from './preload-api/app/web-updater-api'
import { createWebWorkspacePortsApi } from './preload-api/host-capabilities/web-workspace-ports-api'
import { createWebLinkPreviewApi } from './preload-api/browser/web-link-preview-api'
import { createWorkspaceCleanupApi } from './preload-api/workspaces/web-workspace-cleanup-api'
import { createWebWorkspaceSpaceApi } from './preload-api/workspaces/web-workspace-space-api'
import { createWebWorkspaceSessionApi } from './preload-api/workspaces/web-workspace-session-api'
import { createWorktreesApi } from './preload-api/workspaces/web-worktrees-api'
import { readStoredWebRuntimeEnvironment } from './pairing/web-runtime-environment'

export function installWebPreloadApi(): void {
  webRuntimeState.activeEnvironment = readStoredWebRuntimeEnvironment()
  const webWindow = window as unknown as { __ORCA_WEB_CLIENT__?: boolean }
  webWindow.__ORCA_WEB_CLIENT__ = true
  window.api = withFallback(createWebPreloadApi(), []) as PreloadApi
}

function createWebPreloadApi(): Omit<Partial<PreloadApi>, 'settings' | 'plugins' | 'speech'> & {
  settings: Partial<PreloadApi['settings']>
  plugins: Partial<PreloadApi['plugins']>
  speech: Partial<PreloadApi['speech']>
} {
  return {
    ...createWebAppApi(),
    ...createWebStarNagApi(),
    ...createWebPlatformApi(),
    ...createWebWorkspacePortsApi(),
    linkPreview: createWebLinkPreviewApi(),
    ...createWebOrcaProfilesApi(),
    ...createWebE2EApi(),
    ...createWebSettingsApi(),
    keybindings: createWebKeybindingsApi(),
    ui: createWebUiApi(),
    // Desktop-only: a web client runs in a single browser tab and owns every workspace it opens.
    ownership: {
      windowKey: MAIN_WINDOW_KEY,
      windowKind: 'main',
      get: () => Promise.resolve({ claims: [], ownerByWorkspace: {} }),
      onChanged: () => () => {},
      onMoved: () => () => {},
      onMoveFailed: () => () => {},
      onCreatedElsewhere: () => () => {},
      select: () => Promise.resolve({ ok: false }),
      launchAgent: () => Promise.resolve({ ok: false, code: 'owner_unavailable' }),
      onLaunchAgent: () => () => {},
      replyLaunchAgentResult: () => {},
      onRelease: () => () => {},
      onReleaseAborted: () => () => {},
      replyReleased: () => {}
    },
    plugins: createWebPluginsApi(),
    ...createWebDiagnosticsApi(),
    ...createWebWorkspaceSessionApi(),
    ...createWebOnboardingApi(),
    ...createWebGithubCacheApi(),
    runtime: createWebRuntimeApi(),
    nativeChat: createWebNativeChatApi(),
    speech: createWebSpeechApi(),
    runtimeEnvironments: createRuntimeEnvironmentsApi(),
    repos: createReposApi(),
    worktrees: createWorktreesApi(),
    workspaceCleanup: createWorkspaceCleanupApi(),
    workspaceSpace: createWebWorkspaceSpaceApi(),
    fs: createFileApi(),
    export: createWebExportApi(),
    git: createGitApi(),
    browser: createBrowserApi(),
    emulator: createEmulatorApi(),
    gh: createGitHubApi(),
    gl: createGitLabApi(),
    gitea: createRuntimeGiteaApi((method, params) => callRuntimeResult(method, params)),
    hostedReview: createRuntimeNamespaceApi('hostedReview'),
    linear: createRuntimeNamespaceApi('linear'),
    jira: createWebJiraApi(),
    hooks: createHooksApi(),
    stats: {
      getSummary: async () =>
        callRuntimeResult<StatsSummary>('stats.summary').catch(() => ({
          totalAgentsSpawned: 0,
          totalPRsCreated: 0,
          totalAgentTimeMs: 0,
          firstEventAt: null
        }))
    },
    memory: {
      getSnapshot: () => Promise.resolve(null),
      // The web client reads no local host, so it has nothing to warn about.
      readPerfNoticeSignals: () => Promise.resolve(null),
      countHiddenBrowserPages: () => Promise.resolve(0),
      // Browser pages have no native-window veto; document visibility owns admission.
      resourceWindowVisible: () => Promise.resolve(true),
      onResourceWindowVisibility: () => () => {}
    },
    aiVault: createWebAiVaultApi(),
    claudeUsage: createRuntimeUsageProviderApi(callRuntimeResult, 'claudeUsage'),
    codexUsage: createRuntimeUsageProviderApi(callRuntimeResult, 'codexUsage'),
    openCodeUsage: createRuntimeUsageProviderApi(callRuntimeResult, 'openCodeUsage'),
    museUsage: createRuntimeUsageProviderApi(callRuntimeResult, 'museUsage'),
    preflight: createPreflightApi(),
    notifications: createNotificationsApi(),
    rateLimits: createRateLimitsApi(),
    opencodeGoCredentials: createOpenCodeGoCredentialsApi(),
    minimaxCredentials: createMiniMaxCredentialsApi(),
    zcodePlanCredentials: createZcodePlanCredentialsApi(),
    deepseekCredentials: createDeepSeekCredentialsApi(),
    grokAccounts: createGrokAccountsApi(),
    cursorAccounts: createCursorAccountsApi(),
    copilotAccounts: createCopilotAccountsApi(),
    codexAccounts: createCodexAccountsApi(),
    claudeAccounts: createClaudeAccountsApi(),
    cli: createCliApi(),
    macosTccPrompts: createMacosTccPromptsApi(),
    codexConfigSync: {
      status: () =>
        Promise.resolve({ state: 'synced', reason: null, systemConfigPath: '' } as const)
    },
    developerPermissions: createDeveloperPermissionsApi(),
    computerUsePermissions: createComputerUsePermissionsApi(),
    updater: createUpdaterApi(),
    shell: createShellApi(),
    skills: createSkillsApi(),
    pty: createPtyApi(),
    ssh: createSshApi(),
    wsl: {
      isAvailable: () => callRuntimeResult<boolean>('host.wsl.isAvailable').catch(() => false),
      listDistros: () => callRuntimeResult<string[]>('host.wsl.listDistros').catch(() => []),
      // A web client spawns no local wsl.exe, so it never sees the refusal.
      confirmUnregisteredDistro: () => Promise.resolve(false),
      // A web client picks no local Windows folders.
      resolveMappedDrivePath: () => Promise.resolve(null)
    },
    // Desktop-only: a web client never owns a WSL move's desktop stores.
    wslMove: {
      listPendingRendererRewrites: () => Promise.resolve([]),
      recordStoreRewritten: () => Promise.resolve({ recorded: false, reason: 'gated-off' }),
      preview: () => Promise.resolve({ outcome: 'refused', code: 'wsl_move_unavailable' }),
      start: () => Promise.resolve({ outcome: 'refused', code: 'wsl_move_unavailable' }),
      cancel: () => Promise.resolve(false),
      listUnfinished: () => Promise.resolve([]),
      listKeptEdits: () => Promise.resolve([]),
      listStayedWorkspaces: () => Promise.resolve([]),
      onStayedWorkspaces: () => () => {},
      distroRegistrations: () => Promise.resolve(null),
      isRunning: () => Promise.resolve(false),
      repairWindowsGitWorktrees: () =>
        Promise.resolve({ outcome: 'failed', detail: 'unavailable' }),
      onProgress: () => () => {},
      listOrchestrator: () => Promise.resolve([]),
      orchestratorUserAction: () => Promise.resolve(null),
      orchestratorProjectOpened: () => Promise.resolve(),
      onOrchestratorStatus: () => () => {},
      onOrchestratorSleptPanesRequest: () => () => {},
      answerOrchestratorSleptPanes: () => Promise.resolve()
    },
    // Desktop-only: a web client never converts this computer's projects.
    wslDriveUnc: {
      convert: () => Promise.resolve({ outcome: 'refused', blockers: [] }),
      listPendingRendererRewrites: () => Promise.resolve([]),
      recordStoreRewritten: () => Promise.resolve({ recorded: false, reason: 'gated-off' })
    },
    pwsh: {
      isAvailable: () => callRuntimeResult<boolean>('host.pwsh.isAvailable').catch(() => false)
    },
    gitBash: {
      isAvailable: () => callRuntimeResult<boolean>('host.gitBash.isAvailable').catch(() => false)
    },
    ...createWebAgentStatusApi(),
    ...createWebMobileApi(),
    ...createWebTelemetryApi()
  }
}
