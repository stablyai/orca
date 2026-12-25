import type { StoreRuntimeState } from './store-runtime-state'
import { WORKSPACE_SESSION_DOMAINS } from '../workspace-session-domains'
import type { Store } from './store'
import { LoadedStateAdaptationOperations } from './profile-loading/loaded-state-adaptation'
import { LoadedCohortMigrationOperations } from './profile-loading/loaded-cohort-migrations'
import { LoadedStateParsingOperations } from './profile-loading/loaded-state-parsing'
import { StateSerializationSecretHandlingOperations } from './profile-writing/state-serialization-secret-handling'
import { PrimaryStateWriteOperations } from './profile-writing/primary-state-writes'
import { scheduleSave, WriteSchedulingOperations } from './profile-writing/write-scheduling'
import { WriteFlushBarrierOperations } from './profile-writing/write-flush-barriers'
import { ProfilePreferences } from './profile-preferences/profile-preferences'
import { RepoLifecycleOperations } from './project-catalog/repo-lifecycle-operations'
import { TerminalBindingRecoveryOperations } from './terminal-bindings/terminal-binding-recovery'
import { SessionHostPartitionOperations } from './workspace-sessions/session-host-partitions'
import { SessionSnapshotOperations } from './workspace-sessions/session-snapshot-operations'
import { MetadataLineageOperations } from './workspace-lineage/metadata-lineage-operations'
import { CrossStoreLineagePersistence } from './workspace-lineage/cross-store-lineage-persistence'
import { FolderParentLineagePersistence } from './workspace-lineage/folder-parent-lineage-persistence'
import { WorktreeIdentityAdoption } from './workspace-lineage/worktree-identity-adoption'
import { ProjectCollectionOperations } from './project-catalog/project-collection-operations'
import { AutomationPersistence } from './automation-state/automation-persistence'
import { PipelinePersistence } from './pipeline-state/pipeline-persistence'
import { MobileTabSelectionPersistence } from './profile-preferences/mobile-tab-selection-persistence'
import { BotPersistence } from './bot-state/bot-persistence'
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
import { areHostBotsEnabled } from '../../bots/access/bot-team-policy'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import { botHome } from '../../../shared/bots/bot-home-of'
import { OrcadMigrationBlobInstallPersistence } from '../migrating-orcad-catalog/blob-transfer/orcad-migration-blob-install-persistence'

export type StoreDomainOperations = WriteSchedulingOperations &
  PrimaryStateWriteOperations &
  ProjectCollectionOperations &
  RepoLifecycleOperations &
  MobileTabSelectionPersistence &
  BotPersistence &
  RemoteLayoutSnapshotPersistence &
  HostRepoCatalogSnapshotPersistence &
  PairedPortForwardPersistence &
  SparsePresetPersistence &
  AutomationPersistence &
  PipelinePersistence &
  MetadataLineageOperations &
  CrossStoreLineagePersistence &
  FolderParentLineagePersistence &
  WorktreeIdentityAdoption &
  ProfilePreferences &
  SessionHostPartitionOperations &
  SessionSnapshotOperations &
  PtyBindingPersistenceOperations &
  LayoutCommandPersistence &
  SshProfileOperations &
  RetiredWorktreeNamePersistence &
  SshLeaseRecoveryOperations &
  OrcadSourceExportPersistence &
  OrcadCatalogImportPersistence &
  OrcadMigrationBlobInstallPersistence &
  WriteFlushBarrierOperations

export type StoreDomains = {
  adaptation: LoadedStateAdaptationOperations
  cohorts: LoadedCohortMigrationOperations
  loader: LoadedStateParsingOperations
  serialization: StateSerializationSecretHandlingOperations
  writes: PrimaryStateWriteOperations
  scheduling: WriteSchedulingOperations
  flushBarriers: WriteFlushBarrierOperations
  preferences: ProfilePreferences
  repos: RepoLifecycleOperations
  bindingRecovery: TerminalBindingRecoveryOperations
  sessions: SessionHostPartitionOperations
  sessionSnapshots: SessionSnapshotOperations
  metadata: MetadataLineageOperations
  crossStoreLineage: CrossStoreLineagePersistence
  folderParentLineage: FolderParentLineagePersistence
  worktreeIdentityAdoption: WorktreeIdentityAdoption
  projects: ProjectCollectionOperations
  automations: AutomationPersistence
  pipelines: PipelinePersistence
  mobileTabSelections: MobileTabSelectionPersistence
  bots: BotPersistence
  remoteLayoutSnapshots: RemoteLayoutSnapshotPersistence
  hostRepoCatalogSnapshots: HostRepoCatalogSnapshotPersistence
  pairedPortForwards: PairedPortForwardPersistence
  sparsePresets: SparsePresetPersistence
  ptyBindings: PtyBindingPersistenceOperations
  layoutCommands: LayoutCommandPersistence
  sshProfiles: SshProfileOperations
  retiredWorktreeNames: RetiredWorktreeNamePersistence
  sshLeases: SshLeaseRecoveryOperations
  orcadSourceExport: OrcadSourceExportPersistence
  orcadCatalogImports: OrcadCatalogImportPersistence
  orcadMigrationBlobInstalls: OrcadMigrationBlobInstallPersistence
}

export const STORE_DOMAIN_OPERATION_CLASSES = [
  WriteSchedulingOperations,
  PrimaryStateWriteOperations,
  ProjectCollectionOperations,
  RepoLifecycleOperations,
  MobileTabSelectionPersistence,
  BotPersistence,
  RemoteLayoutSnapshotPersistence,
  HostRepoCatalogSnapshotPersistence,
  PairedPortForwardPersistence,
  SparsePresetPersistence,
  AutomationPersistence,
  PipelinePersistence,
  MetadataLineageOperations,
  CrossStoreLineagePersistence,
  FolderParentLineagePersistence,
  WorktreeIdentityAdoption,
  ProfilePreferences,
  SessionHostPartitionOperations,
  SessionSnapshotOperations,
  PtyBindingPersistenceOperations,
  LayoutCommandPersistence,
  SshProfileOperations,
  RetiredWorktreeNamePersistence,
  SshLeaseRecoveryOperations,
  OrcadSourceExportPersistence,
  OrcadCatalogImportPersistence,
  OrcadMigrationBlobInstallPersistence,
  WriteFlushBarrierOperations
] as const

export function installStoreDomainContexts(target: Store, domains: StoreDomains): void {
  // Mixed-in methods need each domain's private context symbols installed on Store too.
  for (const domain of Object.values(domains)) {
    for (const key of Object.getOwnPropertySymbols(domain)) {
      const { value } = Object.getOwnPropertyDescriptor(domain, key) ?? {}
      Object.defineProperty(target, key, { value })
    }
  }
}

export function createStoreDomains(runtime: StoreRuntimeState): StoreDomains {
  const adaptation = new LoadedStateAdaptationOperations(runtime)
  const cohorts = new LoadedCohortMigrationOperations(runtime)
  const loader = new LoadedStateParsingOperations(runtime, cohorts)
  const serialization = new StateSerializationSecretHandlingOperations(runtime)
  const writes = new PrimaryStateWriteOperations(runtime, serialization)
  const scheduling = new WriteSchedulingOperations(runtime, writes)
  const flushBarriers = new WriteFlushBarrierOperations(runtime, writes)
  const preferences = new ProfilePreferences(runtime, scheduling)
  const repos = new RepoLifecycleOperations(runtime, scheduling)
  const bindingRecovery = new TerminalBindingRecoveryOperations(runtime)
  const sessions = new SessionHostPartitionOperations(runtime, scheduling, bindingRecovery)
  const sessionSnapshots = new SessionSnapshotOperations(
    runtime,
    sessions,
    bindingRecovery,
    scheduling
  )
  const metadata = new MetadataLineageOperations(runtime, scheduling, sessions)
  const projects = new ProjectCollectionOperations(runtime, repos, scheduling, metadata)
  const automations = new AutomationPersistence(runtime, flushBarriers, preferences)
  const pipelines = new PipelinePersistence(runtime)
  const mobileTabSelections = new MobileTabSelectionPersistence(runtime, scheduling)
  const remoteLayoutSnapshots = new RemoteLayoutSnapshotPersistence(runtime, scheduling)
  const sparsePresets = new SparsePresetPersistence(runtime, scheduling)
  const ptyBindings = new PtyBindingPersistenceOperations(runtime, sessions)
  const sshProfiles = new SshProfileOperations(runtime, scheduling, repos, () =>
    serialization.sessionSaveBaseline.clear()
  )
  const retiredWorktreeNames = new RetiredWorktreeNamePersistence(runtime, scheduling)
  const sshLeases = new SshLeaseRecoveryOperations(
    runtime,
    flushBarriers,
    bindingRecovery,
    scheduling
  )
  const orcadCatalogImports = new OrcadCatalogImportPersistence(runtime, repos, scheduling)
  const bots = new BotPersistence(runtime, scheduling)
  return {
    adaptation,
    cohorts,
    loader,
    serialization,
    writes,
    scheduling,
    flushBarriers,
    preferences,
    repos,
    bindingRecovery,
    sessions,
    sessionSnapshots,
    metadata,
    crossStoreLineage: new CrossStoreLineagePersistence(runtime, scheduling),
    folderParentLineage: new FolderParentLineagePersistence(runtime, scheduling),
    worktreeIdentityAdoption: new WorktreeIdentityAdoption(runtime, metadata),
    projects,
    automations,
    pipelines,
    mobileTabSelections,
    bots,
    remoteLayoutSnapshots,
    hostRepoCatalogSnapshots: new HostRepoCatalogSnapshotPersistence(runtime, scheduling),
    pairedPortForwards: new PairedPortForwardPersistence(runtime, scheduling),
    sparsePresets,
    ptyBindings,
    layoutCommands: new LayoutCommandPersistence(
      runtime,
      sessions,
      // Retry persistence for terminal closes retained after failed writes; a close edits sessions only.
      () => scheduleSave(scheduling, WORKSPACE_SESSION_DOMAINS),
      // A bot's Home leads its page: a pin change never moves another tab ahead of it.
      (workspace) => {
        const bot = areHostBotsEnabled(preferences.getSettings())
          ? botOfHomeWorkspace(bots.getBots(), workspace)
          : null
        return bot ? botHome(bot, 'owner') : null
      }
    ),
    sshProfiles,
    retiredWorktreeNames,
    sshLeases,
    orcadSourceExport: new OrcadSourceExportPersistence(runtime),
    orcadCatalogImports,
    orcadMigrationBlobInstalls: new OrcadMigrationBlobInstallPersistence(runtime)
  }
}
