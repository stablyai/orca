import { useTranslation } from 'react-i18next'
import { ModalBoundary, OverlayBoundary } from './root-surfaces/app-root-surface-boundaries'
import { OnboardingLanguageLoading } from '../components/onboarding/OnboardingLanguageLoading'
import { useLanguageReadiness } from '../i18n/language-readiness'
import { memo, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { RecoverableRenderErrorBoundary } from '../components/error-boundaries/RecoverableRenderErrorBoundary'
import NewWorkspaceComposerModal from '../components/new-workspace/composer/NewWorkspaceComposerModal'
import { CrashReportDialog } from '../components/crash-report/CrashReportDialog'
import { MarkdownTemplatePicker } from '../components/editor/markdown/documents/MarkdownTemplatePicker'
import RecentTabSwitcher from '../components/tab-bar/recent-switcher/RecentTabSwitcher'
import { SkillFreshnessUpdateDialogHost } from '../components/skills/freshness/SkillFreshnessUpdateDialogHost'
import { StarNagAgentValueMomentObserver } from '../components/star-nag/StarNagAgentValueMomentObserver'
import { NativeChatResumeToasts } from '../components/native-chat-recovery/toast/NativeChatResumeToastHost'
import { McpStaleTerminalsStartupOffer } from '../components/settings/mcp-servers/McpStaleTerminalsStartupOffer'
import { StarNagToastHost } from '../components/star-nag/StarNagToastHost'
import { LanguagePackDiscoveryHost } from '../components/languages/LanguagePackDiscoveryHost'
import { PluginInstallTrustDialogHost } from '../components/plugins/dialogs/PluginInstallTrustDialogHost'
import { TelemetryFirstLaunchSurface } from '../components/onboarding/telemetry/TelemetryFirstLaunchSurface'
import { ZoomOverlay } from './chrome/ZoomOverlay'
import { WslMoveDialogHost } from '../components/wsl-move/WslMoveDialog'
import { AgentCliUpdateFailedDialogHost } from '../components/agent-cli-update/AgentCliUpdateFailedDialogHost'
import { MacosUpdateRequirementHost } from '../components/macos-update-requirement/MacosUpdateRequirementHost'
import { shouldRenderPetOverlay } from '../components/pet/pet-overlay-visibility'
import { useAppStore } from '../store/index'
import { shouldMountUpdateCardForStatus } from './root-surfaces/update-notification-visibility'
import { useLazyModalMounts } from './root-surfaces/use-lazy-modal-mounts'
import { AppNotificationCards } from './root-surfaces/AppNotificationCards'
import {
  usePreloadWorktreeJumpPalette,
  WorktreeJumpPalette
} from '../components/worktree-jump/worktree-jump-palette-preload'
import { AiVaultSessionHistoryDialog } from '../components/right-sidebar/ai-vault/session-list/agent-session-history-dialog-preload'
import { usePrefetchAvatarCapability } from '../components/bots/avatar-generation-capability-store'
import { useLocalAgentCliUpdateCheck } from '../components/agent-cli-update/use-local-agent-cli-update-check'
import {
  selectAppRootSurfacePetEnabled,
  selectAppRootSurfaceTelemetryOptedIn,
  selectAppRootSurfaceVoiceControlEnabled,
  selectAppRootSurfaceVoiceEnabled
} from './root-surfaces/app-root-surface-settings'
import type { FloatingWorkspacePanelState } from '../components/floating-terminal/workspace/use-floating-workspace-panel'
import type { OnboardingGate } from './startup/use-onboarding-and-feature-tips'

const QuickOpen = lazy(() => import('../components/file-actions/quick-open/QuickOpen'))
const WorkspaceCleanupDialog = lazy(
  () => import('../components/workspace-cleanup/WorkspaceCleanupDialog')
)
const StatusBar = lazy(() =>
  import('../components/status-bar/StatusBar').then((module) => ({ default: module.StatusBar }))
)
const SetupGuideModal = lazy(() => import('../components/setup-guide/SetupGuideModal'))
const FeatureWallModal = lazy(() => import('../components/feature-wall/FeatureWallModal'))
const FeatureTipsModal = lazy(() => import('../components/feature-tips/FeatureTipsModal'))
const AddRepoDialog = lazy(
  () => import('../components/sidebar/project-admission/dialog/AddRepoDialog')
)
const NonGitFolderDialog = lazy(
  () => import('../components/sidebar/project-admission/dialog/NonGitFolderDialog')
)
const AddProjectFromFolderDialog = lazy(
  () => import('../components/sidebar/project-admission/dialog/AddProjectFromFolderDialog')
)
const DiagramViewerModal = lazy(() => import('../components/editor/diagrams/DiagramViewerModal'))
const ProjectAddedDialog = lazy(
  () => import('../components/sidebar/project-admission/completion/ProjectAddedDialog')
)
const NodeDistMirrorDialog = lazy(
  () => import('../components/ssh-host-recovery/NodeDistMirrorDialog')
)
const NativeChatAccountUsageDialog = lazy(
  () => import('../components/native-chat/usage/NativeChatAccountUsageDialog')
)
const DeleteWorktreeDialog = lazy(
  () => import('../components/sidebar/workspace-actions/deletion/DeleteWorktreeDialog')
)
const PreservedBranchBatchReviewModal = lazy(
  () => import('../components/sidebar/workspace-actions/deletion/PreservedBranchBatchReviewModal')
)
const DictationController = lazy(() =>
  import('../components/dictation/DictationController').then((module) => ({
    default: module.DictationController
  }))
)
const VoiceControlController = lazy(() =>
  import('../components/voice-control/VoiceControlController').then((module) => ({
    default: module.VoiceControlController
  }))
)
const SshPassphraseDialog = lazy(() =>
  import('../components/ssh-authentication/SshPassphraseDialog').then((module) => ({
    default: module.SshPassphraseDialog
  }))
)
const RemoteServerUpdateDialog = lazy(
  () => import('../components/settings/runtime-environments/updates/RemoteServerUpdateDialog')
)
const ContextualTourOverlay = lazy(() =>
  import('../components/contextual-tours/ContextualTourOverlay').then((module) => ({
    default: module.ContextualTourOverlay
  }))
)
const SetupGuideTelemetryObserver = lazy(() =>
  import('../components/setup-guide/SetupGuideTelemetryObserver').then((module) => ({
    default: module.SetupGuideTelemetryObserver
  }))
)
const FloatingTerminalPanel = lazy(() =>
  import('../components/floating-terminal/FloatingTerminalPanel').then((module) => ({
    default: module.FloatingTerminalPanel
  }))
)
// Load the pet asset/overlay only when enabled.
const PetOverlay = lazy(() => import('../components/pet/PetOverlay'))
// Avoid fetching onboarding assets for users past first launch.
const OnboardingFlow = lazy(() => import('../components/onboarding/OnboardingFlow'))

/** Keep root overlays in stable sibling order; fetch gated chunks only when their surfaces can appear. Memoized so active-workspace App renders skip every root overlay. */
export const AppRootSurfaces = memo(function AppRootSurfaces(props: {
  floatingWorkspace: FloatingWorkspacePanelState
  onboardingGate: OnboardingGate
}): React.JSX.Element {
  const t = useTranslate()
  const { floatingWorkspace, onboardingGate } = props
  // Memoized: subscribe so a language change still repaints its labels.
  useTranslation()
  const languageReady = useLanguageReadiness((state) => state.ready)
  const { mountedLazyModalIds, shouldMountAddRepoDialog } = useLazyModalMounts()
  usePreloadWorktreeJumpPalette()
  usePrefetchAvatarCapability()
  useLocalAgentCliUpdateCheck()
  const activeView = useAppStore((s) => s.activeView)
  const activeModal = useAppStore((s) => s.activeModal)
  // Subscribe only to consumed settings so unrelated preferences cannot rerender every overlay.
  const voiceEnabled = useAppStore(selectAppRootSurfaceVoiceEnabled)
  const voiceControlEnabled = useAppStore(selectAppRootSurfaceVoiceControlEnabled)
  const petEnabled = useAppStore(selectAppRootSurfacePetEnabled)
  const telemetryOptedIn = useAppStore(selectAppRootSurfaceTelemetryOptedIn)
  const statusBarVisible = useAppStore((s) => s.statusBarVisible)
  const persistedUIReady = useAppStore((s) => s.persistedUIReady)
  const petVisible = useAppStore((s) => s.petVisible)
  const dictationState = useAppStore((s) => s.dictationState)
  const updateStatus = useAppStore((s) => s.updateStatus)
  const activeContextualTourId = useAppStore((s) => s.activeContextualTourId)
  const hasSshCredentialRequest = useAppStore((s) => s.sshCredentialQueue.length > 0)
  const remoteServerUpdateDialogOpen = useAppStore((s) => s.remoteServerUpdateDialogOpen)

  const renderPetOverlay = shouldRenderPetOverlay({ persistedUIReady, petEnabled, petVisible })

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
      {statusBarVisible ? (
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
      {/* Keep Create in the entry bundle so a stale lazy chunk cannot strand users. */}
      {activeModal === 'new-workspace-composer' ? (
        <ModalBoundary boundaryId="modal.new-workspace-composer" resetKey>
          <NewWorkspaceComposerModal />
        </ModalBoundary>
      ) : null}
      <Suspense fallback={null}>
        {shouldMountAddRepoDialog ? (
          <ModalBoundary boundaryId="modal.add-repo" resetKey={activeModal === 'add-repo'}>
            <AddRepoDialog />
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
        {/* Own store, not activeModal: another modal must never evict a running move. */}
        <WslMoveDialogHost />
        {/* Opened by toast, SSH host row and terminal pane. */}
        {activeModal === 'node-dist-mirror' ? (
          <ModalBoundary boundaryId="modal.node-dist-mirror" resetKey>
            <NodeDistMirrorDialog />
          </ModalBoundary>
        ) : null}
        <AgentCliUpdateFailedDialogHost />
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
      </Suspense>
      <Suspense fallback={null}>
        {mountedLazyModalIds.has('quick-open') ? (
          <ModalBoundary boundaryId="modal.quick-open" resetKey={activeModal === 'quick-open'}>
            <QuickOpen />
          </ModalBoundary>
        ) : null}
        {mountedLazyModalIds.has('worktree-palette') ? (
          <ModalBoundary
            boundaryId="modal.worktree-palette"
            resetKey={activeModal === 'worktree-palette'}
          >
            <WorktreeJumpPalette />
          </ModalBoundary>
        ) : null}
        {mountedLazyModalIds.has('setup-guide') ? (
          <ModalBoundary boundaryId="modal.setup-guide" resetKey={activeModal === 'setup-guide'}>
            <SetupGuideModal />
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
      {persistedUIReady && (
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
      {renderPetOverlay ? (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.pet" resetKey={petVisible}>
            <PetOverlay />
          </OverlayBoundary>
        </Suspense>
      ) : null}
      <MacosUpdateRequirementHost />
      <AppNotificationCards
        activeView={activeView}
        shouldMountUpdateCard={shouldMountUpdateCardForStatus(updateStatus)}
        chatUiHereCornerCardOpen={onboardingGate.chatUiHereCornerCardOpen}
        onChatUiHereCornerCardClose={() => onboardingGate.setChatUiHereCornerCardOpen(false)}
      />
      <OverlayBoundary boundaryId="overlay.native-chat-resume-on-restart" resetKey={activeView}>
        <NativeChatResumeToasts />
        <McpStaleTerminalsStartupOffer />
      </OverlayBoundary>
      <OverlayBoundary boundaryId="overlay.star-nag-toast" resetKey={activeView}>
        <StarNagToastHost />
      </OverlayBoundary>
      <StarNagAgentValueMomentObserver />
      <LanguagePackDiscoveryHost
        onboardingKnown={onboardingGate.onboarding !== null}
        onboardingVisible={onboardingGate.shouldRender}
      />
      <PluginInstallTrustDialogHost />
      {/* Mount once per session; the internal gate selects pre-telemetry users (telemetry-plan.md §First-launch experience). */}
      <OverlayBoundary boundaryId="overlay.telemetry-first-launch" resetKey={telemetryOptedIn}>
        <TelemetryFirstLaunchSurface />
      </OverlayBoundary>
      <OverlayBoundary boundaryId="overlay.zoom" resetKey={activeView}>
        <ZoomOverlay />
      </OverlayBoundary>
      <Suspense fallback={null}>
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
      <RecoverableRenderErrorBoundary
        boundaryId="modal.crash-report"
        surface="modal"
        reportAsCrash={false}
        resetKey={activeModal}
        compact
        title={t('auto.App.722d03aa62', 'The crash report dialog hit an error.')}
        description={t(
          'auto.App.acd66311dc',
          'Use the Help menu after retrying if you still need diagnostics.'
        )}
      >
        <CrashReportDialog />
      </RecoverableRenderErrorBoundary>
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
      {(voiceEnabled || dictationState !== 'idle') && (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.dictation" resetKey={activeView}>
            <DictationController />
          </OverlayBoundary>
        </Suspense>
      ) : null}
      {voiceControlEnabled ? (
        <Suspense fallback={null}>
          <OverlayBoundary boundaryId="overlay.voice-control" resetKey={activeView}>
            <VoiceControlController />
          </OverlayBoundary>
        </Suspense>
      ) : null}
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
