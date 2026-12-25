import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { withTerminalWebglPrime } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-chunk-prime'

export const QuickOpen = lazy(() => import('../../components/file-actions/quick-open/QuickOpen'))
export const WorkspaceCleanupDialog = lazy(
  () => import('../../components/workspace-cleanup/WorkspaceCleanupDialog')
)
export const DeleteOldOrcaChatsDialog = lazy(
  () => import('../../components/perf-notices/DeleteOldOrcaChatsDialog')
)
export const StatusBar = lazy(() =>
  import('../../components/status-bar/StatusBar').then((module) => ({ default: module.StatusBar }))
)
export const SetupGuideModal = lazy(() => import('../../components/setup-guide/SetupGuideModal'))
export const FeatureWallModal = lazy(() => import('../../components/feature-wall/FeatureWallModal'))
export const FeatureTipsModal = lazy(() => import('../../components/feature-tips/FeatureTipsModal'))
export const AddRepoDialog = lazy(
  () => import('../../components/sidebar/project-admission/dialog/AddRepoDialog')
)
export const NonGitFolderDialog = lazy(
  () => import('../../components/sidebar/project-admission/dialog/NonGitFolderDialog')
)
export const AddProjectFromFolderDialog = lazy(
  () => import('../../components/sidebar/project-admission/dialog/AddProjectFromFolderDialog')
)
export const DiagramViewerModal = lazy(
  () => import('../../components/editor/diagrams/DiagramViewerModal')
)
export const ProjectAddedDialog = lazy(
  () => import('../../components/sidebar/project-admission/completion/ProjectAddedDialog')
)
export const NodeDistMirrorDialog = lazy(
  () => import('../../components/ssh-host-recovery/NodeDistMirrorDialog')
)
export const NativeChatAccountUsageDialog = lazy(
  () => import('../../components/native-chat/usage/NativeChatAccountUsageDialog')
)
export const DeleteWorktreeDialog = lazy(
  () => import('../../components/sidebar/workspace-actions/deletion/DeleteWorktreeDialog')
)
export const PreservedBranchBatchReviewModal = lazy(
  () =>
    import('../../components/sidebar/workspace-actions/deletion/PreservedBranchBatchReviewModal')
)
export const DictationController = lazy(() =>
  import('../../components/dictation/DictationController').then((module) => ({
    default: module.DictationController
  }))
)
export const SshPassphraseDialog = lazy(() =>
  import('../../components/ssh-authentication/SshPassphraseDialog').then((module) => ({
    default: module.SshPassphraseDialog
  }))
)
export const RemoteServerUpdateDialog = lazy(
  () => import('../../components/settings/runtime-environments/updates/RemoteServerUpdateDialog')
)
export const ContextualTourOverlay = lazy(() =>
  import('../../components/contextual-tours/ContextualTourOverlay').then((module) => ({
    default: module.ContextualTourOverlay
  }))
)
export const SetupGuideTelemetryObserver = lazy(() =>
  import('../../components/setup-guide/SetupGuideTelemetryObserver').then((module) => ({
    default: module.SetupGuideTelemetryObserver
  }))
)
export const FloatingTerminalPanel = lazy(
  withTerminalWebglPrime(() =>
    import('../../components/floating-terminal/FloatingTerminalPanel').then((module) => ({
      default: module.FloatingTerminalPanel
    }))
  )
)
// Load the pet asset/overlay only when enabled.
export const PetSurface = lazy(() => import('../../components/pet/PetSurface'))
// Avoid fetching onboarding assets for users past first launch.
export const OnboardingFlow = lazy(() => import('../../components/onboarding/OnboardingFlow'))
// Headless toast driver over async-loaded restart offers.
export const NativeChatResumeToasts = lazy(() =>
  import('../../components/native-chat-recovery/toast/NativeChatResumeToastHost').then(
    (module) => ({ default: module.NativeChatResumeToasts })
  )
)
export const WorkspaceCleanupSetupDialog = lazy(
  () => import('../../components/settings/workspace-cleanup/WorkspaceCleanupSetupDialog'),
  { reloadKey: 'workspace-cleanup-setup-dialog' }
)
export const NewTabChooserDialog = lazy(
  () => import('../../components/tab-group/landing/NewTabChooserDialog'),
  { reloadKey: 'new-tab-chooser-dialog' }
)
