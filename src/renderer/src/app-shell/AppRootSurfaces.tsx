import { ModalBoundary, OverlayBoundary } from './root-surfaces/app-root-surface-boundaries'
import { LazyBackgroundService } from './LazyBackgroundService'
import { OnboardingLanguageLoading } from '../components/onboarding/OnboardingLanguageLoading'
import { useLanguageReadiness } from '../i18n/language-readiness'
import { memo, Suspense, useCallback, useEffect, useState } from 'react'
import { listenForDictationSetup } from '../components/dictation/dictation-control-events'
import { createPortal } from 'react-dom'
import { useTranslate } from '@/i18n/use-translate'
import { RecoverableRenderErrorBoundary } from '../components/error-boundaries/RecoverableRenderErrorBoundary'
import { CrashReportDialog } from '../components/crash-report/CrashReportDialog'
import { MarkdownTemplatePicker } from '../components/editor/markdown/documents/MarkdownTemplatePicker'
import RecentTabSwitcher from '../components/tab-bar/recent-switcher/RecentTabSwitcher'
import { SkillFreshnessUpdateDialogHost } from '../components/skills/freshness/SkillFreshnessUpdateDialogHost'
import {
  SecondaryStarNagRunObserver,
  StarNagAgentValueMomentObserver
} from '../components/star-nag/StarNagAgentValueMomentObserver'
import { McpStaleTerminalsStartupOffer } from '../components/settings/mcp-servers/McpStaleTerminalsStartupOffer'
import { LanguagePackDiscoveryHost } from '../components/languages/LanguagePackDiscoveryHost'
import { PluginInstallTrustDialogHost } from '../components/plugins/dialogs/PluginInstallTrustDialogHost'
import { TelemetryFirstLaunchSurface } from '../components/onboarding/telemetry/TelemetryFirstLaunchSurface'
import { isPairedWebClientWindow } from './chrome/desktop-window-chrome'
import { ZoomOverlay } from './chrome/ZoomOverlay'
import { HistorySwipeIndicator } from './chrome/HistorySwipeIndicator'
import { WindowDropSurfaces } from './WindowDropSurfaces'
import { WslHostSetAsideDialogHost } from '../components/wsl-host-set-aside/WslHostSetAsideDialogHost'
import { SidebarModalHost } from '../components/sidebar/SidebarModalHost'
import { WslMoveDialogHost } from '../components/wsl-move/WslMoveDialog'
import { WslMoveTypingLockDialog } from '../components/wsl-move/WslMoveTypingLockDialog'
import { AgentCliUpdateFailedDialogHost } from '../components/agent-cli-update/AgentCliUpdateFailedDialogHost'
import { AgentHookNotices } from '../components/agent-hooks/AgentHookNotices'
import { OrcaYamlTrustDialogHost } from '../components/sidebar/workspace-creation/hook-trust/OrcaYamlTrustDialogHost'
import { HookQuestionOverComposer } from '../components/sidebar/workspace-creation/hook-trust/HookQuestionOverComposer'
import { MacosUpdateRequirementHost } from '../components/macos-update-requirement/MacosUpdateRequirementHost'
import { shouldRenderPetOverlay } from '../components/pet/pet-overlay-visibility'
import { UnsentFolderPromptDialogHost } from '../components/sidebar/workspace-creation/folder/UnsentFolderPromptDialogHost'
import * as ownership from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getTitlebarSidebarToggle } from '@/components/app-rail/titlebar-sidebar-toggle-ref'
import { useDialogFocusReturn } from '@/components/dismiss/use-dialog-focus-return'
import { shouldMountUpdateCardForStatus } from './root-surfaces/update-notification-visibility'
import { useLazyModalMounts } from './root-surfaces/use-lazy-modal-mounts'
import { AppNotificationCards } from './root-surfaces/AppNotificationCards'
import { WorktreeJumpPalette } from '@/components/worktree-jump/worktree-jump-palette-preload'
import { NewWorkspaceComposerSurface } from './root-surfaces/NewWorkspaceComposerSurface'
import { WorktreeJumpPaletteLoading } from './root-surfaces/WorktreeJumpPaletteLoading'
import { useWorkspaceDialogPreloads } from './root-surfaces/use-workspace-dialog-preloads'
import { AiVaultSessionHistoryDialog } from '../components/right-sidebar/ai-vault/session-list/agent-session-history-dialog-preload'
import { usePrefetchAvatarCapability } from '../components/bots/avatars/avatar-generation-capability-store'
import { useLocalAgentCliUpdateCheck } from '../components/agent-cli-update/use-local-agent-cli-update-check'
import * as surfaceSettings from './root-surfaces/app-root-surface-settings'
import type { FloatingWorkspacePanelState } from '../components/floating-terminal/workspace/use-floating-workspace-panel'
import type { OnboardingGate } from './startup/use-onboarding-and-feature-tips'

import {
  AddProjectFromFolderDialog,
  AddRepoDialog,
  ContextualTourOverlay,
  DeleteOldOrcaChatsDialog,
  DeleteWorktreeDialog,
  DiagramViewerModal,
  DictationController,
  FeatureTipsModal,
  FeatureWallModal,
  FloatingTerminalPanel,
  NativeChatAccountUsageDialog,
  NativeChatResumeToasts,
  MoveTabToWorkspaceDialog,
  NodeDistMirrorDialog,
  NonGitFolderDialog,
  OnboardingFlow,
  PetSurface,
  PreservedBranchBatchReviewModal,
  ProjectAddedDialog,
  QuickOpen,
  RemoteServerUpdateDialog,
  SetupGuideModal,
  SetupGuideTelemetryObserver,
  SshPassphraseDialog,
  StatusBar,
  WorkspaceCleanupDialog,
  WorkspaceCleanupSetupDialog
} from './root-surfaces/app-root-lazy-surfaces'

const isLeftColumnOpener = (opener: HTMLElement | null): boolean =>
  opener?.closest('[data-app-left-column]') != null

/** Keep root overlays in stable sibling order; fetch gated chunks only when their surfaces can appear. Memoized so active-workspace App renders skip every root overlay. */
export const AppRootSurfaces = memo(function AppRootSurfaces({
  floatingWorkspace,
  onboardingGate
}: {
  floatingWorkspace: FloatingWorkspacePanelState
  onboardingGate: OnboardingGate
}): React.JSX.Element {
  const t = useTranslate()
  const languageReady = useLanguageReadiness((state) => state.ready)
  const { mountedLazyModalIds, shouldMountAddRepoDialog } = useLazyModalMounts()
  usePrefetchAvatarCapability()
  useLocalAgentCliUpdateCheck()
  const activeView = useAppStoreKey('activeView')
  const activeModal = useAppStoreKey('activeModal')
  const returnSetupGuideFocus = useDialogFocusReturn(activeModal === 'setup-guide', {
    fallback: getTitlebarSidebarToggle,
    fallbackFor: isLeftColumnOpener,
    matchLabel: false
  })
  // Subscribe only to consumed settings so unrelated preferences cannot rerender every overlay.
  const shouldMountDictation = useAppStore(
    (s) => surfaceSettings.selectAppRootSurfaceVoiceEnabled(s) || s.dictationState !== 'idle'
  )
  const [firstRun, setFirstRun] = useState(false)
  const finishFirstRun = useCallback(() => setFirstRun(false), [])
  useEffect(() => {
    if (!shouldMountDictation && !firstRun && !isPairedWebClientWindow()) {
      return listenForDictationSetup(() => setFirstRun(true))
    }
    return undefined
  }, [shouldMountDictation, firstRun])
  const petEnabled = useAppStore(surfaceSettings.selectAppRootSurfacePetEnabled)
  const telemetryOptedIn = useAppStore(surfaceSettings.selectAppRootSurfaceTelemetryOptedIn)
  const statusBarVisible = useAppStoreKey('statusBarVisible')
  const supportsStatusBar = ownership.useWindowSupportsStatusBar()
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  useWorkspaceDialogPreloads(persistedUIReady)
  const petVisible = useAppStoreKey('petVisible')
  const shouldMountUpdateCard = useAppStoreKey('updateStatus', (updateStatus) =>
    shouldMountUpdateCardForStatus(updateStatus)
  )
  const activeContextualTourId = useAppStoreKey('activeContextualTourId')
  const hasSshCredentialRequest = useAppStoreKey(
    'sshCredentialQueue',
    (sshCredentialQueue) => sshCredentialQueue.length > 0
  )
  const remoteServerUpdateDialogOpen = useAppStoreKey('remoteServerUpdateDialogOpen')

  return (
    <>
      {floatingWorkspace.shouldMountPanel ? (
        <Suspense fallback={null}>
          <OverlayBoundary
            boundaryId="overlay.floating-workspace"
            resetKey={floatingWorkspace.open}
            title={t('auto.App.1b3024bcd6', 'The floating workspace hit an error.')}
            description={t(
              'auto.App.7cbfbf622f',
              'Retry the floating workspace or close and reopen it.'
            )}
          >
            <FloatingTerminalPanel
              open={floatingWorkspace.open}
              onOpenChange={floatingWorkspace.setOpenWithFocus}
              tourInteractionSnapshot={floatingWorkspace.tourInteractionSnapshotRef.current}
            />
          </OverlayBoundary>
        </Suspense>
      ) : null}
      {statusBarVisible && supportsStatusBar ? (
        <Suspense fallback={<div className="h-6 min-h-[24px] shrink-0 bg-shell-frame" />}>
          <OverlayBoundary
            boundaryId="overlay.status-bar"
            resetKey={activeView}
            title={t('auto.App.2e8ff36f94', 'The status bar hit an error.')}
            description={t('auto.App.8a023cea1f', 'Retry the status bar to remount its controls.')}
          >
            <StatusBar floatingTerminalOpen={floatingWorkspace.open} />
          </OverlayBoundary>
        </Suspense>
      ) : null}
      {activeModal === 'none' && <UnsentFolderPromptDialogHost />}
      {activeModal === 'new-workspace-composer' ? (
        <ModalBoundary boundaryId="modal.new-workspace-composer" resetKey>
          <NewWorkspaceComposerSurface />
        </ModalBoundary>
      ) : null}
      <Suspense fallback={null}>
        {shouldMountAddRepoDialog ? (
          <ModalBoundary boundaryId="modal.add-repo" resetKey={activeModal === 'add-repo'}>
            <AddRepoDialog fallback={null} recoveryEnabled={activeModal === 'add-repo'} />
          </ModalBoundary>
        ) : null}
        {/* Settings can add projects without Sidebar; host its handoff dialogs here too. */}
        {activeModal === 'confirm-non-git-folder' ? (
          <ModalBoundary boundaryId="modal.confirm-non-git-folder" resetKey>
            <NonGitFolderDialog />
          </ModalBoundary>
        ) : null}
        {activeModal === 'confirm-add-project-from-folder' ? (
          <ModalBoundary boundaryId="modal.confirm-add-project-from-folder" resetKey>
            <AddProjectFromFolderDialog />
          </ModalBoundary>
        ) : null}
        {activeModal === 'project-added' ? (
          <ModalBoundary boundaryId="modal.project-added" resetKey>
            <ProjectAddedDialog />
          </ModalBoundary>
        ) : null}
        {/* Root hosting prevents chat capture handlers receiving /resume and /usage dialog events. */}
        {activeModal === 'agent-session-history' ? (
          <ModalBoundary boundaryId="modal.agent-session-history" resetKey>
            <AiVaultSessionHistoryDialog />
          </ModalBoundary>
        ) : null}
        {activeModal === 'chat-account-usage' ? (
          <ModalBoundary boundaryId="modal.chat-account-usage" resetKey>
            <NativeChatAccountUsageDialog />
          </ModalBoundary>
        ) : null}
        <ModalBoundary boundaryId="modal.sidebar" resetKey={activeModal}>
          <SidebarModalHost />
        </ModalBoundary>
        {/* Own store, not activeModal: another modal must never evict a running move. */}
        <WslMoveDialogHost />
        <WslHostSetAsideDialogHost />
        {/* Opened by toast, SSH host row and terminal pane. */}
        {activeModal === 'node-dist-mirror' ? (
          <ModalBoundary boundaryId="modal.node-dist-mirror" resetKey>
            <NodeDistMirrorDialog />
          </ModalBoundary>
        ) : null}
        {activeModal === 'move-tab-to-workspace' ? (
          <ModalBoundary boundaryId="modal.move-tab-to-workspace" resetKey>
            <MoveTabToWorkspaceDialog />
          </ModalBoundary>
        ) : null}
        <AgentCliUpdateFailedDialogHost />
        <AgentHookNotices />
        {/* The viewer must outlive the virtualized chat row that opened it. */}
        {activeModal === 'diagram-viewer' ? (
          <ModalBoundary boundaryId="modal.diagram-viewer" resetKey>
            <DiagramViewerModal />
          </ModalBoundary>
        ) : null}
      </Suspense>
      {/* Keep lazy root surfaces under the shared Radix Tooltip provider. */}
      <Suspense fallback={null}>
        {mountedLazyModalIds.has('workspace-cleanup') ? (
          <ModalBoundary
            boundaryId="modal.workspace-cleanup"
            resetKey={activeModal === 'workspace-cleanup'}
          >
            <WorkspaceCleanupDialog />
          </ModalBoundary>
        ) : null}
        {activeModal === 'workspace-cleanup-setup' ? (
          <ModalBoundary boundaryId="modal.workspace-cleanup-setup" resetKey>
            <WorkspaceCleanupSetupDialog />
          </ModalBoundary>
        ) : null}
        {mountedLazyModalIds.has('quick-open') ? (
          <ModalBoundary boundaryId="modal.quick-open" resetKey={activeModal === 'quick-open'}>
            <QuickOpen />
          </ModalBoundary>
        ) : null}
        {mountedLazyModalIds.has('setup-guide') ? (
          <ModalBoundary boundaryId="modal.setup-guide" resetKey={activeModal === 'setup-guide'}>
            <SetupGuideModal onCloseAutoFocus={returnSetupGuideFocus} />
          </ModalBoundary>
        ) : null}
        {mountedLazyModalIds.has('feature-wall') ? (
          <ModalBoundary boundaryId="modal.feature-wall" resetKey={activeModal === 'feature-wall'}>
            <FeatureWallModal />
          </ModalBoundary>
        ) : null}
        {mountedLazyModalIds.has('feature-tips') ? (
          <ModalBoundary boundaryId="modal.feature-tips" resetKey={activeModal === 'feature-tips'}>
            <FeatureTipsModal />
          </ModalBoundary>
        ) : null}
      </Suspense>
      {mountedLazyModalIds.has('worktree-palette') ? (
        <ModalBoundary
          boundaryId="modal.worktree-palette"
          resetKey={activeModal === 'worktree-palette'}
        >
          <Suspense fallback={<WorktreeJumpPaletteLoading />}>
            <WorktreeJumpPalette />
          </Suspense>
        </ModalBoundary>
      ) : null}
      {persistedUIReady && !ownership.isSecondaryAppWindow() && (
        <Suspense fallback={null}>
          <SetupGuideTelemetryObserver />
        </Suspense>
      )}
      {activeContextualTourId !== null && (
        <Suspense fallback={null}>
          <ContextualTourOverlay />
        </Suspense>
      )}
      {/* Wait for UI hydration so default visibility cannot flash a saved-hidden pet. */}
      {shouldRenderPetOverlay({ persistedUIReady, petEnabled, petVisible }) ? (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.pet" resetKey={petVisible}>
            <PetSurface />
          </OverlayBoundary>
        </Suspense>
      ) : null}
      <MacosUpdateRequirementHost />
      <AppNotificationCards
        activeView={activeView}
        shouldMountUpdateCard={shouldMountUpdateCard}
        chatUiHereCornerCardOpen={onboardingGate.chatUiHereCornerCardOpen}
        onChatUiHereCornerCardClose={() => onboardingGate.setChatUiHereCornerCardOpen(false)}
        onboardingClosedAt={onboardingGate.onboarding?.closedAt}
      />
      <OverlayBoundary boundaryId="overlay.native-chat-resume-on-restart" resetKey={activeView}>
        <LazyBackgroundService
          boundaryId="app.background.native-chat-resume-toasts"
          resetKey={activeView}
        >
          <NativeChatResumeToasts />
        </LazyBackgroundService>
        <McpStaleTerminalsStartupOffer />
      </OverlayBoundary>
      {ownership.isSecondaryAppWindow() ? (
        <SecondaryStarNagRunObserver />
      ) : (
        <StarNagAgentValueMomentObserver />
      )}
      <LanguagePackDiscoveryHost
        onboardingKnown={onboardingGate.onboarding !== null}
        onboardingVisible={onboardingGate.shouldRender}
      />
      <PluginInstallTrustDialogHost />
      <WslMoveTypingLockDialog />
      {/* Mount once per session; the internal gate selects pre-telemetry users. */}
      <OverlayBoundary boundaryId="overlay.telemetry-first-launch" resetKey={telemetryOptedIn}>
        <TelemetryFirstLaunchSurface />
      </OverlayBoundary>
      <OverlayBoundary boundaryId="overlay.zoom" resetKey={activeView}>
        <ZoomOverlay />
      </OverlayBoundary>
      <OverlayBoundary boundaryId="overlay.history-swipe" resetKey>
        <HistorySwipeIndicator />
      </OverlayBoundary>
      <OverlayBoundary boundaryId="overlay.window-drop-highlight" resetKey>
        <WindowDropSurfaces />
      </OverlayBoundary>
      <Suspense fallback={null}>
        {activeModal === 'delete-old-orca-chats' ? (
          <ModalBoundary boundaryId="modal.delete-old-orca-chats" resetKey>
            <DeleteOldOrcaChatsDialog />
          </ModalBoundary>
        ) : null}
        {activeModal === 'delete-worktree' ? (
          <ModalBoundary boundaryId="modal.delete-worktree" resetKey>
            <DeleteWorktreeDialog />
          </ModalBoundary>
        ) : null}
        {activeModal === 'preserved-branch-review' ? (
          <ModalBoundary boundaryId="modal.preserved-branch-review" resetKey>
            <PreservedBranchBatchReviewModal />
          </ModalBoundary>
        ) : null}
        <OrcaYamlTrustDialogHost />
        <HookQuestionOverComposer />
      </Suspense>
      {hasSshCredentialRequest ? (
        <Suspense fallback={null}>
          <ModalBoundary boundaryId="modal.ssh-passphrase" resetKey={activeModal}>
            <SshPassphraseDialog />
          </ModalBoundary>
        </Suspense>
      ) : null}
      <ModalBoundary boundaryId="modal.markdown-template-picker" resetKey={activeModal}>
        <MarkdownTemplatePicker />
      </ModalBoundary>
      <ModalBoundary
        boundaryId="modal.crash-report"
        reportAsCrash={false}
        resetKey={activeModal}
        title={t('auto.App.722d03aa62', 'The crash report dialog hit an error.')}
        description={t(
          'auto.App.acd66311dc',
          'Use the Help menu after retrying if you still need diagnostics.'
        )}
      >
        <CrashReportDialog />
      </ModalBoundary>
      {onboardingGate.onboarding && onboardingGate.shouldRender
        ? createPortal(
            <Suspense fallback={null}>
              <RecoverableRenderErrorBoundary
                boundaryId="modal.onboarding"
                surface="modal"
                className="fixed inset-0 z-40 bg-background"
                title={t('auto.App.f02d37278a', 'Onboarding hit an error.')}
                description={t(
                  'auto.App.221a95ba38',
                  'Retry onboarding or close it and continue in the app.'
                )}
              >
                {languageReady ? (
                  <OnboardingFlow
                    onboarding={onboardingGate.onboarding}
                    onOnboardingChange={onboardingGate.setOnboarding}
                  />
                ) : (
                  <OnboardingLanguageLoading />
                )}
              </RecoverableRenderErrorBoundary>
            </Suspense>,
            document.body
          )
        : null}
      {(shouldMountDictation || firstRun) && (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.dictation" resetKey={activeView}>
            <DictationController onFirstRunEnd={firstRun ? finishFirstRun : undefined} />
          </OverlayBoundary>
        </Suspense>
      )}
      <OverlayBoundary boundaryId="overlay.recent-tab-switcher" resetKey={activeView}>
        <RecentTabSwitcher />
      </OverlayBoundary>
      {/* Its live terminal requires the link-routing preference context. */}
      <OverlayBoundary boundaryId="overlay.skill-freshness-update-dialog">
        <SkillFreshnessUpdateDialogHost />
      </OverlayBoundary>
      {remoteServerUpdateDialogOpen && (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.remote-server-update-dialog">
            <RemoteServerUpdateDialog />
          </OverlayBoundary>
        </Suspense>
      )}
    </>
  )
})
