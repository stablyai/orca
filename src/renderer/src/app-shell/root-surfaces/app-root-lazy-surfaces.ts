import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'

export const QuickOpen = lazy(() => import('../../components/file-actions/quick-open/QuickOpen'))
export const WorkspaceCleanupDialog = lazy(
  () => import('../../components/workspace-cleanup/WorkspaceCleanupDialog')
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
export const FloatingTerminalPanel = lazy(() =>
  import('../../components/floating-terminal/FloatingTerminalPanel').then((module) => ({
    default: module.FloatingTerminalPanel
  }))
)
// Load the pet asset/overlay only when enabled.
export const PetOverlay = lazy(() => import('../../components/pet/PetOverlay'))
// Avoid fetching onboarding assets for users past first launch.
export const OnboardingFlow = lazy(() => import('../../components/onboarding/OnboardingFlow'))
export const CrashReportDialog = lazy(() =>
  import('../../components/crash-report/CrashReportDialog').then((module) => ({
    default: module.CrashReportDialog
  }))
)
export const MarkdownTemplatePicker = lazy(() =>
  import('../../components/editor/markdown/documents/MarkdownTemplatePicker').then((module) => ({
    default: module.MarkdownTemplatePicker
  }))
)
export const RecentTabSwitcher = lazy(
  () => import('../../components/tab-bar/recent-switcher/RecentTabSwitcher')
)
export const SkillFreshnessUpdateDialogHost = lazy(() =>
  import('../../components/skills/freshness/SkillFreshnessUpdateDialogHost').then((module) => ({
    default: module.SkillFreshnessUpdateDialogHost
  }))
)
export const StarNagAgentValueMomentObserver = lazy(() =>
  import('../../components/star-nag/StarNagAgentValueMomentObserver').then((module) => ({
    default: module.StarNagAgentValueMomentObserver
  }))
)
export const NativeChatResumeToasts = lazy(() =>
  import('../../components/native-chat-recovery/toast/NativeChatResumeToastHost').then(
    (module) => ({
      default: module.NativeChatResumeToasts
    })
  )
)
export const McpStaleTerminalsStartupOffer = lazy(() =>
  import('../../components/settings/mcp-servers/McpStaleTerminalsStartupOffer').then((module) => ({
    default: module.McpStaleTerminalsStartupOffer
  }))
)
export const StarNagToastHost = lazy(() =>
  import('../../components/star-nag/StarNagToastHost').then((module) => ({
    default: module.StarNagToastHost
  }))
)
export const PluginInstallTrustDialogHost = lazy(() =>
  import('../../components/plugins/dialogs/PluginInstallTrustDialogHost').then((module) => ({
    default: module.PluginInstallTrustDialogHost
  }))
)
export const TelemetryFirstLaunchSurface = lazy(() =>
  import('../../components/onboarding/telemetry/TelemetryFirstLaunchSurface').then((module) => ({
    default: module.TelemetryFirstLaunchSurface
  }))
)
export const WslMoveDialogHost = lazy(() =>
  import('../../components/wsl-move/WslMoveDialog').then((module) => ({
    default: module.WslMoveDialogHost
  }))
)
export const AgentCliUpdateFailedDialogHost = lazy(() =>
  import('../../components/agent-cli-update/AgentCliUpdateFailedDialogHost').then((module) => ({
    default: module.AgentCliUpdateFailedDialogHost
  }))
)
export const OrcaYamlTrustDialogHost = lazy(() =>
  import('../../components/sidebar/workspace-creation/hook-trust/OrcaYamlTrustDialogHost').then(
    (module) => ({
      default: module.OrcaYamlTrustDialogHost
    })
  )
)
export const MacosUpdateRequirementHost = lazy(() =>
  import('../../components/macos-update-requirement/MacosUpdateRequirementHost').then((module) => ({
    default: module.MacosUpdateRequirementHost
  }))
)
