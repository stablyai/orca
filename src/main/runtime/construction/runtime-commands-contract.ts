import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { WatcherRemovalDeadline } from '../../workspaces/removal/watcher-removal-drain'
import type { PaneAgents } from '../agent-session/status/pane-agents-contract'
import type { RuntimeClientSettingsController } from '../client/settings/runtime-client-settings'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { RuntimeFileCommands } from '../files/runtime-file-commands'
import type { AdvertisedRuntimeCapabilities } from '../hosts/advertised-runtime-capabilities'
import type { RuntimeAutomationCommandSurface } from '../integrations/automations/runtime-automation-command-surface'
import type { RuntimeAutomationController } from '../integrations/automations/runtime-automation-controller'
import type { RuntimeOrchestration } from '../orchestration/runtime-orchestration-contract'
import type { Late } from '../parts/late'
import type { RuntimeProjects } from '../repositories/runtime-projects-contract'
import type { StructuredChatHost } from '../session-tabs/chat/structured-chat-host-contract'
import type { SessionTabLists } from '../session-tabs/publication/session-tab-lists-contract'
import type { SessionTabEdits } from '../session-tabs/session-tab-edits-contract'
import type { TerminalQueries } from '../terminal/query/terminal-queries-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../workspace-layout/workspace-layouts-contract'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { RuntimeWorkspaceFileTargetLookup } from '../workspaces/known-workspace-file-target'
import type { RuntimeWorkspaces } from '../workspaces/runtime-workspaces-contract'
import type { SavedSessions } from '../workspaces/session-hosts/saved-sessions-contract'
import type { RuntimeWorkspaceFileTargets } from '../workspaces/workspace-file-session-targets'
import type { GitWorktreeSelectorOptions } from '../workspaces/catalog/workspace-selector-candidates'
import type { LazyRuntimeAiVaultCommands } from './lazy-runtime-host-controllers'
import type { RuntimeHost } from './runtime-host-contract'

/** The file, git, review, account and skill commands. */
export type RuntimeCommands = {
  readonly clientSettings: RuntimeClientSettingsController
  readonly automation: RuntimeAutomationController
  readonly runtimeFileTargets: RuntimeWorkspaceFileTargets
  readonly aiVault: LazyRuntimeAiVaultCommands
  readonly files: RuntimeFileCommands
  readonly closeFileWatchersForRemoval: (
    worktreePath: string,
    connectionId?: string,
    deadline?: WatcherRemovalDeadline
  ) => Promise<void>
  readonly acquireFileWatcherRemoval: (
    worktreePath: string,
    connectionId?: string
  ) => Promise<{
    finish(removed: boolean): Promise<void>
  }>
  readonly advertisedCapabilities: AdvertisedRuntimeCapabilities
  readonly workspaceFileTargets: RuntimeWorkspaceFileTargetLookup
  /** The automation commands, which the service also offers as its own. */
  readonly automations: RuntimeAutomationCommandSurface

  resolveRuntimeGitTarget(
    worktreeSelector: string,
    options?: GitWorktreeSelectorOptions
  ): ReturnType<RuntimeWorkspaceFileTargets['resolveGitTarget']>
  resolveRuntimeFileTarget(
    worktreeSelector: string,
    options?: GitWorktreeSelectorOptions
  ): ReturnType<RuntimeWorkspaceFileTargets['resolveFileTarget']>
  getUIState(): PersistedUIState
  getCommittedTrustedOrcaHooks(): PersistedTrustedOrcaHooks
  /** CI-line watches run on every host once it serves (`admit`), whether or not a chat was ever opened. */
  startPullRequestWatches(options?: { admit?: boolean }): void
}

export type RuntimeCommandsDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  sessions: SavedSessions
  agents: PaneAgents
  layout: WorkspaceLayouts
  tabs: SessionTabLists
  queries: TerminalQueries
  tabEdits: SessionTabEdits
  chatHost: StructuredChatHost

  projects: Late<RuntimeProjects, 'repositories'>
  workspaces: Late<RuntimeWorkspaces, 'beforeEditorSave' | 'remoteFetches'>
}

/** What the runtime service offers its callers from here. */
export const RUNTIME_COMMANDS_API = [
  'acquireFileWatcherRemoval',
  'agentCliAutoUpdate',
  'artifacts',
  'clientSettings',
  'clientUi',
  'closeFileWatchersForRemoval',
  'getCommittedTrustedOrcaHooks',
  'getUIState',
  'hostPRCache',
  'listHostPRCacheWorktrees',
  'loadLinearCommands',
  'mobileMarkdownTabs',
  'recordFeatureInteraction',
  'resolveRuntimeFileTarget',
  'startPullRequestWatches',
  'tabListFiles',
  'updateUIState',
  'workspacePorts'
] as const
