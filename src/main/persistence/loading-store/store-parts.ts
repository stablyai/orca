import { TerminalConversationCopies } from './workspace-sessions/terminal-conversation-copies'
import type { StoreRuntimeState } from './store-runtime-state'
import { WORKSPACE_SESSION_DOMAINS } from '../workspace-session-domains'
import { StateSerializationSecretHandlingOperations } from './profile-writing/state-serialization-secret-handling'
import { PrimaryStateWriteOperations } from './profile-writing/primary-state-writes'
import { ProfileStorage } from './profile-writing/profile-storage'
import { WriteSchedulingOperations } from './profile-writing/write-scheduling'
import { WriteFlushBarrierOperations } from './profile-writing/write-flush-barriers'
import { ProfilePreferences } from './profile-preferences/profile-preferences'
import { RepoCatalog } from './project-catalog/repo-catalog'
import { RepoLifecycleOperations } from './project-catalog/repo-lifecycle-operations'
import { TerminalBindingRecoveryOperations } from './terminal-bindings/terminal-binding-recovery'
import { SessionHostPartitionOperations } from './workspace-sessions/session-host-partitions'
import { SessionSnapshotOperations } from './workspace-sessions/session-snapshot-operations'
import { LocalSessionPublication } from './workspace-sessions/workspace-session-snapshot-publication'
import { MetadataLineageOperations } from './workspace-lineage/metadata-lineage-operations'
import { CrossStoreLineagePersistence } from './workspace-lineage/cross-store-lineage-persistence'
import { FolderParentLineagePersistence } from './workspace-lineage/folder-parent-lineage-persistence'
import { WorktreeIdentityAdoption } from './workspace-lineage/worktree-identity-adoption'
import { ProjectCollectionOperations } from './project-catalog/project-collection-operations'
import { AutomationPersistence } from './automation-state/automation-persistence'
import { MobileTabSelectionPersistence } from './profile-preferences/mobile-tab-selection-persistence'
import { BotPersistence } from './bot-state/bot-persistence'
import { CodexResetCreditPersistence } from './codex-reset-credits/codex-reset-credit-persistence'
import { RemoteLayoutSnapshotPersistence } from '../../remote-layout-snapshot/remote-layout-snapshot-persistence'
import { HostRepoCatalogSnapshotPersistence } from '../../host-repo-catalog-snapshot/host-repo-catalog-snapshot-persistence'
import { PairedPortForwardPersistence } from '../../ports/paired-forwards/paired-port-forward-persistence'
import { SparsePresetPersistence } from './project-catalog/sparse-preset-persistence'
import { PtyBindingPersistenceOperations } from './terminal-bindings/pty-binding-persistence'
import { LayoutCommandPersistence } from '../terminal-topology/layout-command-persistence'
import { SshProfileOperations } from './ssh-state/ssh-profile-operations'
import { RetiredWorktreeNamePersistence } from './project-catalog/retired-worktree-name-persistence'
import { SshLeaseRecoveryOperations } from './ssh-state/ssh-lease-recovery-operations'
import { OrcadSourceExportPersistence } from '../migrating-orcad-catalog/source/catalog/orcad-source-export'
import { OrcadCatalogImportPersistence } from '../migrating-orcad-catalog/orcad-catalog-import'
import { OrcadStayedTabImportPersistence } from '../migrating-orcad-catalog/stayed-tabs/orcad-stayed-tab-import'
import { OrcadCommitDurability } from '../migrating-orcad-catalog/catalog-commit/orcad-commit-durability'
import { OrcadMigrationBlobInstallPersistence } from '../migrating-orcad-catalog/blob-transfer/orcad-migration-blob-install-persistence'
import { areHostBotsEnabled } from '../../bots/access/bot-team-policy'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import { botHome } from '../../../shared/bots/chats/bot-home-of'

export type StoreParts = ReturnType<typeof createStoreParts>

/** What a caller needs from the parts of a store, by part: `{ sshTargets: 'updateSshTarget' }`. */
export type StorePartsPick<Needs extends { [Name in keyof StoreParts]?: keyof StoreParts[Name] }> =
  {
    parts: {
      [Name in keyof Needs & keyof StoreParts]: Pick<
        StoreParts[Name],
        Needs[Name] & keyof StoreParts[Name]
      >
    }
  }

/** As StorePartsPick, for hosts that may lack a part or a method. */
export type OptionalStorePartsPick<
  Needs extends { [Name in keyof StoreParts]?: keyof StoreParts[Name] }
> = {
  parts?: {
    [Name in keyof StorePartsPick<Needs>['parts']]?: Partial<StorePartsPick<Needs>['parts'][Name]>
  }
}

/** Builds the parts of one store; those with later dependencies come last. */
export function createStoreParts(runtime: StoreRuntimeState) {
  const serialization = new StateSerializationSecretHandlingOperations(runtime)
  const writes = new PrimaryStateWriteOperations(runtime, serialization)
  const scheduling = new WriteSchedulingOperations(runtime, writes)
  const flushBarriers = new WriteFlushBarrierOperations(runtime, writes)
  const storage = new ProfileStorage(runtime, serialization, writes, scheduling, flushBarriers)
  const preferences = new ProfilePreferences(runtime, scheduling, writes)

  const bindingRecovery = new TerminalBindingRecoveryOperations(runtime)
  const sessions = new SessionHostPartitionOperations(runtime, scheduling, bindingRecovery)
  const sessionSnapshots = new SessionSnapshotOperations(
    runtime,
    sessions,
    new LocalSessionPublication(runtime, sessions, bindingRecovery, scheduling),
    scheduling
  )
  const metadata = new MetadataLineageOperations(runtime, scheduling, sessions)

  const gitUsernameCache = new Map<string, string>()
  const repoCatalog = new RepoCatalog(runtime, scheduling, gitUsernameCache)
  const repos = new RepoLifecycleOperations(runtime, scheduling, repoCatalog)
  const projects = new ProjectCollectionOperations(
    runtime,
    repoCatalog,
    repos,
    scheduling,
    metadata,
    gitUsernameCache
  )

  const bots = new BotPersistence(runtime, scheduling)
  const layoutCommands = new LayoutCommandPersistence(
    runtime,
    sessions,
    sessionSnapshots,
    writes,
    // Retry persistence for terminal closes retained after failed writes; a close edits sessions only.
    () => scheduling.scheduleSave(WORKSPACE_SESSION_DOMAINS),
    // A bot's Home leads its page: a pin change never moves another tab ahead of it.
    (workspace) => {
      const bot = areHostBotsEnabled(preferences.getSettings())
        ? botOfHomeWorkspace(bots.getBots(), workspace)
        : null
      return bot ? botHome(bot, 'owner') : null
    }
  )

  const orcadCommits = new OrcadCommitDurability(runtime.changes)
  return {
    writes,
    scheduling,
    flushBarriers,
    storage,
    preferences,
    sessions,
    sessionSnapshots,
    metadata,
    crossStoreLineage: new CrossStoreLineagePersistence(runtime, scheduling),
    folderParentLineage: new FolderParentLineagePersistence(runtime, scheduling),
    identityAdoption: new WorktreeIdentityAdoption(runtime, metadata),
    repos,
    projects,
    bots,
    layoutCommands,
    ptyBindings: new PtyBindingPersistenceOperations(runtime, sessions, writes),
    automations: new AutomationPersistence(runtime, flushBarriers, preferences),
    terminalConversationCopies: new TerminalConversationCopies(runtime, scheduling),
    mobileTabSelections: new MobileTabSelectionPersistence(runtime, scheduling),
    sparsePresets: new SparsePresetPersistence(runtime, scheduling),
    retiredWorktreeNames: new RetiredWorktreeNamePersistence(runtime, scheduling),
    codexResetCredits: new CodexResetCreditPersistence(runtime, writes),
    remoteLayoutSnapshots: new RemoteLayoutSnapshotPersistence(runtime, scheduling),
    hostRepoCatalogSnapshots: new HostRepoCatalogSnapshotPersistence(runtime, scheduling),
    pairedPortForwards: new PairedPortForwardPersistence(runtime, scheduling),
    sshTargets: new SshProfileOperations(runtime, scheduling, repoCatalog, () =>
      serialization.sessionSaveBaseline.clear()
    ),
    sshLeases: new SshLeaseRecoveryOperations(runtime, flushBarriers, bindingRecovery, scheduling),
    orcadSourceExport: new OrcadSourceExportPersistence(runtime),
    orcadCatalogImports: new OrcadCatalogImportPersistence(
      runtime,
      repoCatalog,
      scheduling,
      orcadCommits
    ),
    orcadBlobInstalls: new OrcadMigrationBlobInstallPersistence(runtime, orcadCommits),
    orcadStayedTabs: new OrcadStayedTabImportPersistence(runtime, metadata, scheduling)
  }
}
