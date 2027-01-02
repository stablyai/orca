import type { z } from 'zod'
import type {
  DesktopOnlyWritableUiKey,
  DesktopWritableUiKey
} from '#shared/desktop-settings/desktop-ui-update-schema'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { WorkspaceCleanupUIState } from '#shared/workspace-cleanup/workspace-cleanup'
import type { UiUpdateFieldsSchema } from './client-ui-schemas'
import type { AssertNoMissingKeys, AssertNoMissingValues } from './ui-state-schema-parity'

// Desktop-local UI keys deliberately omitted from paired RPC parity, still writable via desktop ui:set.
type DesktopOnlyWritableUIState =
  // Desktop-local replay queue: a paired client must not overwrite it.
  | 'pendingRuntimeRepoRemovals'
  // The moved-to-WSL list exists only on the desktop that moved the projects.
  | 'wslMovedSectionCollapsed'
  | 'hiddenWslMovedProjectKeys'
  // Each client pins projects from its own catalog.
  | 'pinnedProjectIds'
  // The usage machine pick names this desktop's hosts, which a paired client's catalog does not share.
  | 'usageMachine'
  // The desktop's folders; paired clients read them through the bot list and keep their own.
  | 'botSidebarFolders'

// Main-only UI fields never arrive from clients; parity checks enforce their deliberate omission from the strict schema.
type MainOnlyReadOnlyUIState =
  | 'jiraSavedFilterState'
  | 'jiraQuickFilterState'
  | '_explorerDisplayRootMigrated'
  // The host derives this rollback marker from accepted status bar items.
  | '_codebuddyStatusBarWasVisible'
  | 'trayMinimizeNoticeShown'
  | 'dashboardPopoutBounds'
  | 'petWindowAnchor'
  | 'windowFullScreen'
  | '_expandedWorktreeCardPropertiesDefaulted'
  | '_jiraIssueWorktreeCardPropertyDefaulted'
  | '_hostWorktreeCardPropertyDefaulted'
  | 'starNagBaselineAgents'
  | 'starNagAppVersion'
  | 'starNagNextThreshold'
  | 'starNagCompleted'
  | 'starNagDeferredUntil'
  | 'starNagAgentValueMomentAppVersion'
  | 'starNagCleanAgentRuns'
  // Decided by the desktop at launch; a paired client must not mark onboarding settled.
  | 'onboardingSettled'
  | 'launchesSinceOnboardingClosed'
  | 'onboardingLastLaunchId'
  // Teammates' own Activity marks: written only through agentActivity.mark on the host.
  | 'teammateActivityMarks'
  // The execution host changes these only through notifications.setThreadSnooze.
  | 'threadNotificationSnoozes'
  // Written by the execution host itself as threads close, and through the threads methods.
  | 'threadRecords'
  | 'threadRecordsFloor'
  // Written only through mobileAnnouncements.seen.
  | 'mobileAnnouncementsSeen'

type MainOwnedUIState = MainOnlyReadOnlyUIState | DesktopOnlyWritableUIState
const _uiUpdateParity: AssertNoMissingKeys<
  Omit<PersistedUIState, MainOwnedUIState>,
  z.infer<UiUpdateFieldsSchema>
> = true
void _uiUpdateParity

const _desktopUiWritableParity: [
  Exclude<DesktopOnlyWritableUIState, DesktopOnlyWritableUiKey>,
  Exclude<DesktopOnlyWritableUiKey, DesktopOnlyWritableUIState>,
  Exclude<keyof Omit<PersistedUIState, MainOnlyReadOnlyUIState>, DesktopWritableUiKey>,
  Exclude<DesktopWritableUiKey, keyof Omit<PersistedUIState, MainOnlyReadOnlyUIState>>
] extends [never, never, never, never]
  ? true
  : never = true
void _desktopUiWritableParity

// Check every shared key's z.input domain: key parity alone missed enum values, and transforms narrow z.infer.
const _uiUpdateValueParity: AssertNoMissingValues<
  Omit<PersistedUIState, MainOwnedUIState>,
  z.input<UiUpdateFieldsSchema>
> = true
void _uiUpdateValueParity

// Check nested keys too: structural extends permits extras that strict workspaceCleanup would reject, including newer filter groups.
type WorkspaceCleanupSchema = NonNullable<z.input<UiUpdateFieldsSchema>['workspaceCleanup']>
const _workspaceCleanupParity: AssertNoMissingKeys<
  WorkspaceCleanupUIState,
  WorkspaceCleanupSchema
> = true
void _workspaceCleanupParity
const _workspaceCleanupValueParity: AssertNoMissingValues<
  WorkspaceCleanupUIState,
  WorkspaceCleanupSchema
> = true
void _workspaceCleanupValueParity
