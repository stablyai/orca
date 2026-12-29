import type {
  SavedStartPage,
  StartPageDraft,
  StartPageDraftLink,
  StartPages
} from './start-page-state'
import type { PersistedTrustedOrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { PairedHookTrustPairing } from '../../../runtime/repo-hooks/remote-orca-hook-trust'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import type { FeatureInteractionState } from '../../../../../shared/feature-education/interactions/feature-interactions'
import type {
  FeatureTipId,
  FeatureTipSeenId
} from '../../../../../shared/feature-education/feature-tips'
import type { ChatUiLaunchTipVariant } from '../../../../../shared/feature-education/chat-ui-launch-tip-audience'
import type { ContextualTourId } from '../../../../../shared/feature-education/contextual-tours/contextual-tours'
import type { OrcaHookTrustKind } from '../../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { SettingsNavigationTarget } from '../../../components/settings/navigation/settings-navigation-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WslMovedProject } from '../../../../../shared/wsl-move/wsl-moved-project'
import type { WorktreeNavHistorySlice } from './workspace-navigation-history'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { UISliceCore } from './ui-slice-contract-core'
import type { UISlicePreferences } from './ui-slice-contract-preferences'

export type AppRailPreferences = Partial<
  Pick<
    GlobalSettings,
    | 'appRailAutoHide'
    | 'showTasksButton'
    | 'showAutomationsButton'
    | 'showArtifactsButton'
    | 'showSkillsButton'
    | 'showPluginsButton'
    | 'showMobileButton'
  >
>

export type AppRailPreview = Pick<UISliceCore, 'activeView' | 'sidebarOpen'> &
  Pick<UISlicePreferences, 'sidebarBody'> & {
    workspaceIdAtCursor: string | null
    workspaceHistory?: Pick<
      WorktreeNavHistorySlice,
      'worktreeNavHistory' | 'worktreeNavHistoryIndex'
    >
    history: Pick<WorktreeNavHistorySlice, 'worktreeNavHistory' | 'worktreeNavHistoryIndex'>
    page: Pick<
      UISliceCore,
      | Extract<keyof UISliceCore, `previousViewBefore${string}`>
      | 'taskPageData'
      | 'githubTaskDrawerWorkItem'
      | 'automationsPageBotFilterRequest'
      | 'automationsPageLocationRequest'
      | 'pendingAutomationRunNavigation'
    >
    preferences: AppRailPreferences
    preferenceEdits: ReadonlyMap<string, symbol>
    saving: boolean
    startedAt: number
  }

export type AppRailIntroStage = 'intro' | 'preview'

export type WorktreeCardsIntroChoice = 'classic' | 'v1' | 'v2'

export type UISliceContextual = {
  openSettingsPage: () => void
  closeSettingsPage: () => void
  settingsNavigationTarget: SettingsNavigationTarget | null
  openSettingsTarget: (target: NonNullable<UISliceContextual['settingsNavigationTarget']>) => void
  clearSettingsTarget: () => void
  /** Section Settings reopens on when nothing targets one. Renderer-only; never persisted. */
  lastSettingsSectionId: string
  setLastSettingsSectionId: (sectionId: string) => void
  /** Entry keys retain last-pick order so regrouping resolves aliases. Renderer-only; never persisted. */
  settingsProjectHostSelection: Record<string, ExecutionHostId>
  settingsProjectSetupSelection: Record<string, string>
  setSettingsProjectHostSelection: (
    selectionKey: string,
    hostId: ExecutionHostId,
    setupId?: string
  ) => void
  /** One-shot nested Settings accordion deep link; Appearance clears it on consumption. */
  appearanceAccordionDeepLink: 'interface' | 'terminal' | 'window' | null
  setAppearanceAccordionDeepLink: (
    section: NonNullable<UISliceContextual['appearanceAccordionDeepLink']>
  ) => void
  clearAppearanceAccordionDeepLink: () => void
  activeModal:
    | 'none'
    | 'create-worktree'
    | 'edit-meta'
    | 'delete-worktree'
    | 'delete-thread'
    | 'delete-perforce-copy'
    | 'copy-up-perforce-copy'
    | 'perforce-copies'
    | 'perforce-open-for-edit'
    | 'preserved-branch-review'
    | 'forget-ssh-workspace'
    | 'wsl-drive-unc-convert'
    | 'confirm-add-project-from-folder'
    | 'confirm-non-git-folder'
    | 'confirm-remove-folder'
    | 'confirm-sleep-twin'
    | 'add-repo'
    | 'quick-open'
    | 'worktree-palette'
    | 'workspace-cleanup'
    | 'workspace-cleanup-setup'
    | 'delete-old-orca-chats'
    | 'project-added'
    | 'worktree-visibility'
    | 'setup-guide'
    | 'feature-wall'
    | 'bot-templates'
    | 'feature-tips'
    | 'new-workspace-composer'
    | 'confirm-orca-yaml-hooks'
    | 'diagram-viewer'
    | 'agent-session-history'
    | 'chat-account-usage'
    | 'node-dist-mirror'
    | 'move-tab-to-workspace'
    | 'agent-cli-update-failed'
  modalData: Record<string, unknown>
  openModal: (modal: UISliceContextual['activeModal'], data?: Record<string, unknown>) => void
  closeModal: () => void
  /** Unified sidebar only; always empty while it is off. */
  startPages: StartPages
  /** Opens a start page without closing an open modal. */
  openStartPage: (data?: Record<string, unknown>) => void
  /** `returns` goes back to the page the user came from, as closing the tab does. */
  leaveStartPage: (options?: { returns?: boolean }) => void
  /** Hides one page, whether or not it is shown; `data` starts it over from there once opened. */
  parkStartPage: (id: number, data?: Record<string, unknown>) => void
  /** Unmounts a page the user left. */
  restStartPage: (id: number) => void
  /** Set while what a page sent is on its way, so New opens another page. */
  markStartPageHandingOver: (id: number, handingOver: boolean) => void
  /** What a draft asked for is there, so the draft goes unless it was changed since. */
  finishStartPageDraft: (link: StartPageDraftLink, delivery?: Promise<boolean>) => void
  showStartPage: (id: number) => void
  reportStartPageDraft: (id: number, draft: StartPageDraft) => void
  /** Adds an earlier run's drafts, each one asleep until it is opened. */
  restoreStartPages: (saved: readonly SavedStartPage[]) => void
  /** Removes one page for good, or every page when the setting goes off. */
  closeStartPage: (id: number | 'all') => void
  featureTipsSeenIds: FeatureTipSeenId[]
  markFeatureTipsSeen: (ids: FeatureTipId[]) => void
  /** Main's once-decided Chat UI launch tip variant; null until read. */
  chatUiLaunchTipVariant: ChatUiLaunchTipVariant | null
  setChatUiLaunchTipVariant: (variant: ChatUiLaunchTipVariant) => void
  featureInteractions: FeatureInteractionState
  /** Whether the profile had opened the workspace board before this launch; null until persisted UI loads. */
  workspaceBoardUsedBeforeLaunch: boolean | null
  recordFeatureInteraction: (id: FeatureInteractionId) => Promise<void>
  contextualToursSeenIds: ContextualTourId[]
  contextualToursAutoEligible: boolean | null
  activeContextualTourId: ContextualTourId | null
  activeContextualTourStepIndex: number
  activeContextualTourSource: string | null
  activeContextualTourSourceDetached: boolean
  activeContextualTourWasFeaturePreviouslyInteracted: boolean
  contextualTourNavigationInteractionSnapshot: Partial<Record<ContextualTourId, boolean>>
  activeContextualTourSuppressed: boolean
  // Tours started this app session. Only one informational tour may start per session; an
  // unfinished action tour started here is paused, not over.
  contextualToursStartedThisSession: ContextualTourId[]
  contextualToursOnboardingVisible: boolean
  contextualToursBlockingSurfaceVisible: boolean
  lastCompletedContextualTourId: ContextualTourId | null
  setContextualToursAutoEligible: (eligible: boolean) => void
  setContextualToursOnboardingVisible: (visible: boolean) => void
  setContextualToursBlockingSurfaceVisible: (visible: boolean) => void
  requestContextualTour: (
    id: ContextualTourId,
    source: string,
    wasFeaturePreviouslyInteracted?: boolean,
    options?: { force?: boolean }
  ) => void
  suppressContextualTour: (id: ContextualTourId, source: string) => void
  detachContextualTourSource: (id: ContextualTourId, source: string) => void
  advanceContextualTour: () => void
  regressContextualTour: () => void
  dismissContextualTour: (id?: ContextualTourId) => void
  completeContextualTour: (id?: ContextualTourId) => void
  cancelContextualTour: (id?: ContextualTourId) => void
  markContextualToursSeen: (ids: ContextualTourId[]) => void
  trustedOrcaHooks: PersistedTrustedOrcaHooks
  markOrcaHookScriptConfirmed: (
    repoId: string,
    kind: OrcaHookTrustKind,
    contentHash: string,
    hostId?: ExecutionHostId,
    options?: { pairing?: PairedHookTrustPairing }
  ) => Promise<PersistedTrustedOrcaHooks | null> | undefined
  markOrcaHookRepoAlwaysTrusted: (
    repoId: string,
    hostId?: ExecutionHostId,
    options?: { pairing?: PairedHookTrustPairing }
  ) => Promise<PersistedTrustedOrcaHooks | null> | undefined
  clearOrcaHookTrustForRepo: (
    repoId: string,
    hostId?: ExecutionHostId,
    options?: { silent?: boolean; pairing?: PairedHookTrustPairing }
  ) => Promise<PersistedTrustedOrcaHooks | null> | undefined
  setupScriptPromptDismissedRepoIds: readonly string[]
  dismissSetupScriptPrompt: (repoHostIdentity: string) => void
  setupGuideSidebarDismissed: boolean
  setupGuideBrowserMilestoneMigrated: boolean
  setupGuideBrowserMilestoneLegacyComplete: boolean
  markSetupGuideBrowserMilestoneMigrated: (legacyComplete: boolean) => void
  browserImportHintHidden: boolean
  setBrowserImportHintHidden: (hidden: boolean) => void
  mobileEmulatorTabIntroDismissed: boolean
  dismissMobileEmulatorTabIntro: () => void
  mobileEmulatorAgentSetupDismissed: boolean
  dismissMobileEmulatorAgentSetup: () => void
  projectOrderManualDefaultNoticeDismissed: boolean
  dismissProjectOrderManualDefaultNotice: () => void
  usagePercentageDisplayChangeNoticeDismissed: boolean
  dismissUsagePercentageDisplayChangeNotice: () => void
  statusBarCompactChangeNoticeDismissed: boolean
  dismissStatusBarCompactChangeNotice: () => void
  /** Onboarding closed 2+ launches and 24h ago; later nudges wait for it. Read-only, decided by main at launch. */
  onboardingSettled: boolean
  usageEmptyStateDismissed: boolean
  dismissUsageEmptyState: () => void
  codexTerminalServerIsolationNoticeSeen: boolean
  markCodexTerminalServerIsolationNoticeSeen: () => void
  botFollowUpsChangeNoticeSeen: boolean
  markBotFollowUpsChangeNoticeSeen: () => void
  codexSharedSettingsNoticeSeen: boolean
  markCodexSharedSettingsNoticeSeen: () => void
  localBaseRefSuggestionFirstSkipped: boolean
  markLocalBaseRefSuggestionFirstSkipped: () => void
  worktreeCardsIntroNoticeSeen: boolean
  markWorktreeCardsIntroNoticeSeen: () => void
  worktreeCardsV2IntroNoticeSeen: boolean
  markWorktreeCardsV2IntroNoticeSeen: () => void
  worktreeCardsMinimalDisplayIntroSeen: boolean
  markWorktreeCardsMinimalDisplayIntroSeen: () => void
  appRailIntroSeen: boolean
  markAppRailIntroSeen: () => Promise<void>
  /** Open App rail intro: the announcement card, or a preview that shows the rail without saving it. Not persisted. */
  appRailPreview: AppRailPreview | null
  updateAppRailPreferences: (updates: AppRailPreferences) => void
  appRailIntroStage: AppRailIntroStage | null
  setAppRailIntroStage: (stage: AppRailIntroStage | null) => void
  /** Open intro note's switch position; previews the chosen card style without saving. Not persisted. */
  worktreeCardsIntroChoice: WorktreeCardsIntroChoice | null
  setWorktreeCardsIntroChoice: (choice: WorktreeCardsIntroChoice | null) => void
  /** Whether the new-user Minimal card display intro note is open. Not persisted. */
  worktreeCardsMinimalDisplayIntroOpen: boolean
  setWorktreeCardsMinimalDisplayIntroOpen: (open: boolean) => void
  /** One-shot pointer at the options button after someone keeps the new cards. Not persisted. */
  worktreeCardsIntroKeptHintOpen: boolean
  setWorktreeCardsIntroKeptHintOpen: (open: boolean) => void
  claudeDiffPanelNoticeSeen: boolean
  markClaudeDiffPanelNoticeSeen: () => void
  wslMovedSectionCollapsed: boolean
  setWslMovedSectionCollapsed: (collapsed: boolean) => void
  /** `wslMovedProjectKey`s of moved-project entries hidden from the sidebar. */
  hiddenWslMovedProjectKeys: readonly string[]
  hideWslMovedProject: (project: Pick<WslMovedProject, 'kind' | 'id' | 'distro'>) => void
  /** Drops hidden keys of projects no longer moved, so a later move lists again. */
  retainHiddenWslMovedProjects: (projects: readonly WslMovedProject[]) => void
}
