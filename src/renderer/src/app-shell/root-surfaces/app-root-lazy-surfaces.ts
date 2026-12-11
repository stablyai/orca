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
  import('../../components/crash-report/CrashReportDialog').then((m) => ({
    default: m.CrashReportDialog
  }))
)
export const MarkdownTemplatePicker = lazy(() =>
  import('../../components/editor/markdown/documents/MarkdownTemplatePicker').then((m) => ({
    default: m.MarkdownTemplatePicker
  }))
)
export const SkillFreshnessUpdateDialogHost = lazy(() =>
  import('../../components/skills/freshness/SkillFreshnessUpdateDialogHost').then((m) => ({
    default: m.SkillFreshnessUpdateDialogHost
  }))
)
export const LanguagePackDiscoveryHost = lazy(() =>
  import('../../components/languages/LanguagePackDiscoveryHost').then((m) => ({
    default: m.LanguagePackDiscoveryHost
  }))
)
export const PluginInstallTrustDialogHost = lazy(() =>
  import('../../components/plugins/dialogs/PluginInstallTrustDialogHost').then((m) => ({
    default: m.PluginInstallTrustDialogHost
  }))
)
export const TelemetryFirstLaunchSurface = lazy(() =>
  import('../../components/onboarding/telemetry/TelemetryFirstLaunchSurface').then((m) => ({
    default: m.TelemetryFirstLaunchSurface
  }))
)
export const WslMoveDialogHost = lazy(() =>
  import('../../components/wsl-move/WslMoveDialog').then((m) => ({
    default: m.WslMoveDialogHost
  }))
)
export const AgentCliUpdateFailedDialogHost = lazy(() =>
  import('../../components/agent-cli-update/AgentCliUpdateFailedDialogHost').then((m) => ({
    default: m.AgentCliUpdateFailedDialogHost
  }))
)
export const OrcaYamlTrustDialogHost = lazy(() =>
  import('../../components/sidebar/workspace-creation/hook-trust/OrcaYamlTrustDialogHost').then(
    (m) => ({ default: m.OrcaYamlTrustDialogHost })
  )
)
export const MacosUpdateRequirementHost = lazy(() =>
  import('../../components/macos-update-requirement/MacosUpdateRequirementHost').then((m) => ({
    default: m.MacosUpdateRequirementHost
  }))
)
export const PluginUpdateReviewHost = lazy(() =>
  import('../../components/plugins/dialogs/PluginUpdateReviewHost').then((m) => ({
    default: m.PluginUpdateReviewHost
  }))
)
export const BrowserWebAuthnAccountDialog = lazy(() =>
  import('../../components/browser-pane/page-prompts/browser-webauthn-account-dialog').then(
    (m) => ({ default: m.BrowserWebAuthnAccountDialog })
  )
)
export const BrowserExtensionInstallDialog = lazy(() =>
  import('../../components/browser-pane/page-prompts/browser-extension-install-dialog').then(
    (m) => ({ default: m.BrowserExtensionInstallDialog })
  )
)
export const BrowserPagePrompts = lazy(() =>
  import('../../components/browser-pane/page-prompts/browser-page-prompts').then((m) => ({
    default: m.BrowserPagePrompts
  }))
)
export const WorktreeBaseFallbackDialog = lazy(
  () =>
    import('../../components/sidebar/workspace-creation/base-ref-update/WorktreeBaseFallbackDialog')
)
export const AccountSwitchDialog = lazy(
  () => import('../../components/provider-accounts/account-switch/AccountSwitchDialog')
)
export const PlainSshTerminalPanels = lazy(() =>
  import('../../components/plain-ssh-terminal/PlainSshTerminalPanels').then((m) => ({
    default: m.PlainSshTerminalPanels
  }))
)
