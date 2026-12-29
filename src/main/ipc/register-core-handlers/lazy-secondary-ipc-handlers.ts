import type { KeybindingOverrides } from '../../../shared/keybindings/types'
import { AVATAR_GENERATION_IPC_CHANNELS } from '../../../shared/backend/backend-local-tools-ipc-channels'
import { WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS } from '../../../shared/backend/backend-worktree-ipc-channels'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { StatsCollector } from '../../stats/collector'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

export const HOSTED_REVIEW_IPC_CHANNELS = [
  'hostedReview:getCreationEligibility',
  'hostedReview:create',
  'hostedReview:createStacked'
] as const

export const WORKSPACE_SPACE_IPC_CHANNELS = WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS

export const WORKSPACE_SPACE_WINDOW_IPC_CHANNELS = [
  'workspaceSpace:openWindow',
  'workspaceSpace:publishWindowState',
  'workspaceSpace:requestWindowState',
  'workspaceSpace:revealWorktree',
  'workspaceSpace:requestWorktreeRefresh',
  'workspaceSpace:requestIssueRefresh',
  'workspaceSpace:publishWindowAnalysis'
] as const

export const ACTIVITY_WINDOW_IPC_CHANNELS = [
  'activityWindow:open',
  'activityWindow:openAgent',
  'activityWindow:consumePendingAgentOpen',
  'activityWindow:receiveMirror',
  'activityWindow:mirrorRequest',
  'activityWindow:publishMirror'
] as const

export function registerLazyActivityWindowHandlers(
  loadNativeSettings: () => Promise<NativeSettingsProjection>,
  getKeybindings?: () => KeybindingOverrides | undefined
): void {
  registerLazyIpcHandleGroup(ACTIVITY_WINDOW_IPC_CHANNELS, async (ipc) => {
    const [{ registerActivityWindowHandlers }, nativeSettings] = await Promise.all([
      import('../activity-window-ipc'),
      loadNativeSettings()
    ])
    registerActivityWindowHandlers(nativeSettings, getKeybindings, ipc)
  })
}

export function registerLazyWorkspaceSpaceWindowHandlers(
  nativeSettings: NativeSettingsProjection,
  getKeybindings?: () => KeybindingOverrides | undefined
): void {
  registerLazyIpcHandleGroup(WORKSPACE_SPACE_WINDOW_IPC_CHANNELS, async (ipc) => {
    const { registerWorkspaceSpaceWindowHandlers } =
      await import('../workspace-space/workspace-space-window')
    registerWorkspaceSpaceWindowHandlers(nativeSettings, getKeybindings, ipc)
  })
}

export const PET_WINDOW_IPC_CHANNELS = [
  'petWindow:isSupported',
  'petWindow:present',
  'petWindow:getPresentation',
  'petWindow:readPet',
  'petWindow:fit',
  'petWindow:drag',
  'petWindow:endDrag',
  'petWindow:openMenu'
] as const

export function registerLazyPetWindowHandlers(
  loadNativeSettings: () => Promise<NativeSettingsProjection>
): void {
  registerLazyIpcHandleGroup(PET_WINDOW_IPC_CHANNELS, async (ipc) => {
    const [{ registerPetWindowHandlers }, nativeSettings] = await Promise.all([
      import('../pets/pet-window-ipc'),
      loadNativeSettings()
    ])
    registerPetWindowHandlers(nativeSettings, ipc)
  })
}

export const TERMINAL_PREVIEW_IPC_CHANNELS = [
  'terminalPreview:connect',
  'terminalPreview:unsubscribe',
  'terminalPreview:input',
  'terminalPreview:ack',
  'terminalPreview:fit'
] as const

export const TERMINAL_RENDER_DESYNC_EVIDENCE_IPC_CHANNELS = [
  'terminal:writeRenderDesyncEvidence'
] as const

export const BROWSER_SERVER_DOWNLOAD_COPY_IPC_CHANNELS = [
  'browser:copyServerDownload',
  'browser:cancelServerDownloadCopy'
] as const

export const MEMORY_IPC_CHANNELS = [
  'memory:getSnapshot',
  'memory:readPerfNoticeSignals',
  'memory:countHiddenBrowserPages',
  'memory:resourceWindowVisible'
] as const

export const GOOGLE_SETUP_IPC_CHANNELS = [
  'googleSetup:pickClientFile',
  'googleSetup:saveAppFile',
  'googleSetup:watchDownloads',
  'googleSetup:stopWatchingDownloads',
  'googleSetup:findDownloadedKey'
] as const

export const SLACK_HAND_OFF_IPC_CHANNELS = ['slackHandOff:redeem'] as const

export { AVATAR_GENERATION_IPC_CHANNELS }

export function registerLazySecondaryIpcHandlers(
  store: Store,
  stats: StatsCollector,
  runtime: OrcaRuntimeService,
  keybindings?: KeybindingService
): void {
  // Populated boots poll PR status; its own group keeps it off the heavy lazy-workspace chunk.
  registerLazyIpcHandleGroup(['hostedReview:forBranch'], async (ipc) => {
    const { registerHostedReviewForBranchHandler } =
      await import('../source-control/hosted-review-for-branch')
    registerHostedReviewForBranchHandler(store, stats, ipc)
  })
  registerLazyIpcHandleGroup(HOSTED_REVIEW_IPC_CHANNELS, async (ipc) => {
    const { registerHostedReviewHandlers } = await import('../source-control/hosted-review')
    registerHostedReviewHandlers(store, stats, ipc)
  })
  registerLazyIpcHandleGroup(WORKSPACE_SPACE_IPC_CHANNELS, async (ipc) => {
    const { registerWorkspaceSpaceHandlers } = await import('../workspace-space/workspace-space')
    registerWorkspaceSpaceHandlers(store, ipc)
  })
  registerLazyIpcHandleGroup(WORKSPACE_SPACE_WINDOW_IPC_CHANNELS, async (ipc) => {
    const [{ registerWorkspaceSpaceWindowHandlers }, { createStoreNativeSettingsProjection }] =
      await Promise.all([
        import('../workspace-space/workspace-space-window'),
        import('../../core-desktop/native-settings-projection')
      ])
    registerWorkspaceSpaceWindowHandlers(
      createStoreNativeSettingsProjection(store),
      () => keybindings?.getOverrides(),
      ipc
    )
  })
  const loadNativeSettings = async (): Promise<NativeSettingsProjection> => {
    const { createStoreNativeSettingsProjection } =
      await import('../../core-desktop/native-settings-projection')
    return createStoreNativeSettingsProjection(store)
  }
  registerLazyActivityWindowHandlers(loadNativeSettings, () => keybindings?.getOverrides())
  registerLazyPetWindowHandlers(loadNativeSettings)
  registerLazyIpcHandleGroup(TERMINAL_PREVIEW_IPC_CHANNELS, async (ipc) => {
    const { registerTerminalPreviewHandlers } = await import('../terminal-views/terminal-preview')
    const { senderIs } = await import('../../window/app-window-registry')
    const { isFullTrustUIRenderer } = await import('../ui')
    const { abortWhenRendererGone } = await import('../renderer-requests/renderer-lifetime-abort')
    registerTerminalPreviewHandlers<Electron.WebContents>(runtime, ipc, {
      isAllowedRenderer: (sender) => senderIs(sender, 'dashboard') || isFullTrustUIRenderer(sender),
      watchRendererGone: abortWhenRendererGone
    })
  })
  registerLazyIpcHandleGroup(TERMINAL_RENDER_DESYNC_EVIDENCE_IPC_CHANNELS, async (ipc) => {
    const { registerTerminalRenderDesyncEvidenceHandler } =
      await import('../terminal-views/terminal-render-desync-evidence')
    registerTerminalRenderDesyncEvidenceHandler(ipc)
  })
  registerLazyIpcHandleGroup(BROWSER_SERVER_DOWNLOAD_COPY_IPC_CHANNELS, async (ipc) => {
    const { registerBrowserServerDownloadCopyHandlers } =
      await import('../browser/browser-server-download-copy-ipc')
    registerBrowserServerDownloadCopyHandlers(ipc)
  })
  registerLazyIpcHandleGroup(MEMORY_IPC_CHANNELS, async (ipc) => {
    const { registerMemoryHandlers } = await import('../memory')
    registerMemoryHandlers(store, ipc)
  })
  registerLazyIpcHandleGroup(GOOGLE_SETUP_IPC_CHANNELS, async (ipc) => {
    const { registerGoogleSetupHandlers } = await import('../google-setup')
    registerGoogleSetupHandlers(ipc)
  })
  registerLazyIpcHandleGroup(SLACK_HAND_OFF_IPC_CHANNELS, async (ipc) => {
    const { registerSlackHandOffHandlers } = await import('../slack-hand-off')
    registerSlackHandOffHandlers(() => runtime.parts.bots.getConnectorCloud(), ipc)
  })
  registerLazyIpcHandleGroup(AVATAR_GENERATION_IPC_CHANNELS, async (ipc) => {
    const { registerAvatarGenerationHandlers } =
      await import('../../avatar-generation/avatar-generation-ipc')
    registerAvatarGenerationHandlers(
      () => runtime.parts.host.accounts.getCommitMessageAgentEnvironment(),
      ipc
    )
  })
}
