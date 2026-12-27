import { permissionSnapshot } from '../profile-preferences/worker-permission-commit-state'
import type { OnboardingAgentSurfaceCohort } from '#shared/telemetry/telemetry-settings-types'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { Repo } from '#shared/repository/repo-types'
import { setMigrationUnsupportedPtyPersistenceListener } from '../../../agent-hooks/observations/migration-unsupported-pty-state'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { moveChatReadMarksAtLoad } from '../../restoring-sessions/chat-read-mark-move-at-load'
import { nameEmptyPersistedTerminalLayoutRoots } from '../../restoring-sessions/empty-terminal-layout-root-repair'
import { dropInvalidWorkspaceLayoutsAtLoad } from '../../restoring-sessions/invalid-workspace-layout-purge'
import { restoreMarkdownPreviewsAtLoad } from '../../restoring-sessions/markdown-previews-at-load'
import { dropOrphanEditorTabsAtLoad } from '../../restoring-sessions/orphan-editor-tabs-at-load'
import { dropTextlessMissingFilesAtLoad } from '../../restoring-sessions/missing-workspace-unsaved-texts'
import { foldRepeatedEditorFilesAtLoad } from '../../restoring-sessions/repeated-editor-files-at-load'
import { repairPersistedTabTerminalPanes } from '../../restoring-sessions/tab-terminal-pane-binding-repair'
import { normalizePersistedPaneIdentityState } from '../../restoring-sessions/workspace-pane-normalization'
import { initializeLoadedDurableSessionDomains } from '../profile-writing/primary-state-write-runtime'
import type {
  ProfileStateAuthorityInitialState,
  ProfileStatePersistenceAuthority,
  ProfileStateStartupPaneAlias
} from '../profile-writing/profile-state-authority'
import type { StoreParts } from '../store-parts'
import type { StoreRuntimeOptions, StoreRuntimeState } from '../store-runtime-state'
import { trackIndexedWorktreeMetaState } from '../worktree-metadata/worktree-meta-structure-index'
import { createInitialHomeWorkspaceState } from './initial-home-workspace-state'
import { LoadedCohortMigrationOperations } from './loaded-cohort-migrations'
import { LoadedStateAdaptationOperations } from './loaded-state-adaptation'
import { LoadedStateParsingOperations } from './loaded-state-parsing'
import { registerLoadedPaneIdentity } from './register-loaded-pane-identity'

export type StoreOptions = StoreRuntimeOptions & {
  initialHomeProject?: Repo
  assignOnboardingAgentSurfaceCohort?: () => OnboardingAgentSurfaceCohort
  serializedState?: string
  collectUnboundPaneAlias?: (entry: ProfileStateStartupPaneAlias) => void
  /** Consume the validated startup read without caching a second copy. */
  initialAuthorityState?: ProfileStateAuthorityInitialState<ProfileStatePersistenceAuthority>
  /** Set when the pre-repair profile copy failed; one-way repairs wait for a boot that has one. */
  skipLayoutOwnerLoadRepairs?: boolean
}

export function assertStoreOptions(options: StoreOptions): void {
  if (options.profileStateAuthority !== undefined && options.serializedState !== undefined) {
    throw new Error('Store cannot use both a profile-state authority and serialized state')
  }
  if (
    options.initialAuthorityState !== undefined &&
    (options.profileStateAuthority === undefined ||
      options.initialAuthorityState.authority !== options.profileStateAuthority)
  ) {
    throw new Error('Store initial authority state must belong to its profile-state authority')
  }
  if (options.profileStateAuthority === undefined && options.serializedState === undefined) {
    throw new Error('Writable Store construction requires a SQLite profile-state authority')
  }
}

type ParsedStartupState = Record<string, unknown> | undefined

/** Reads the saved profile as this version understands it, and whether one existed. */
function readProfile(
  options: StoreOptions,
  parsedState: ParsedStartupState,
  runtime: StoreRuntimeState
): { loaded: PersistedState; documentExisted: boolean } {
  const loader = new LoadedStateParsingOperations(
    runtime,
    new LoadedCohortMigrationOperations(runtime)
  )
  if (options.profileStateAuthority === undefined) {
    if (options.serializedState === undefined) {
      throw new Error('Store requires an authority or a frozen serialized import')
    }
    return { loaded: loader.loadSerialized(options.serializedState), documentExisted: true }
  }
  const initial = options.initialAuthorityState
  if (initial === undefined) {
    const serializedState = options.profileStateAuthority.readSerializedState()
    return {
      loaded: loader.loadFromAuthority(serializedState),
      documentExisted: serializedState !== undefined
    }
  }
  const { assignOnboardingAgentSurfaceCohort: assignCohort } = options
  return initial.takeParsedState !== undefined
    ? {
        loaded: loader.loadParsedFromAuthority(parsedState, assignCohort),
        documentExisted: parsedState !== undefined
      }
    : {
        loaded: loader.loadFromAuthority(initial.serializedState, assignCohort),
        documentExisted: initial.serializedState !== undefined
      }
}

/** Loads, migrates and repairs the profile into `runtime`, then schedules the save those changes need. */
export function loadStoreProfile(
  options: StoreOptions,
  parsedState: ParsedStartupState,
  runtime: StoreRuntimeState,
  parts: StoreParts
): { profileBornThisLoad: boolean } {
  const imported = options.serializedState !== undefined
  const { loaded, documentExisted } = readProfile(options, parsedState, runtime)
  const normalized = normalizePersistedPaneIdentityState(
    nameEmptyPersistedTerminalLayoutRoots(loaded),
    {
      registerAliases: !imported,
      collectUnboundPaneAlias: options.collectUnboundPaneAlias
    }
  )
  const movedReadMarks = moveChatReadMarksAtLoad(normalized.state)
  let initialState = movedReadMarks
  // Only a missing desktop profile document receives initial data; empty saved profiles stay empty.
  if (options.initialHomeProject && !documentExisted) {
    initialState = createInitialHomeWorkspaceState(initialState, options.initialHomeProject)
    runtime.load.requestSave()
  }
  runtime.adoptLoadedState(initialState)
  runtime.workerPermissions.confirm(permissionSnapshot(initialState.settings))
  const adaptation = new LoadedStateAdaptationOperations(runtime)
  adaptation.hydrateFolderWorkspaceDiffComments()
  const adaptedProjectGroups = adaptation.adaptLoadedProjectGroups()
  // Removal paths require registration; load must sweep residue whose owning repo is already gone.
  const sweptRepoIds = parts.repos.sweepDeregisteredRepoResidue()
  // Live startup copies the profile aside first (ensureProfileStatePreMigrationBackup).
  if (!options.skipLayoutOwnerLoadRepairs) {
    const { projects, sessions } = parts
    dropInvalidWorkspaceLayoutsAtLoad(
      {
        getRepos: () => projects.getRepos(),
        getWorkspaceSession: (hostId) => sessions.getWorkspaceSession(hostId),
        getAllWorkspaceSessionPartitionIds: () => sessions.getAllWorkspaceSessionPartitionIds(),
        parts
      },
      runtime.state
    )
    const repaired = repairPersistedTabTerminalPanes(runtime.state)
    const tabbed = dropOrphanEditorTabsAtLoad(repaired)
    runtime.adoptLoadedState(foldRepeatedEditorFilesAtLoad(dropTextlessMissingFilesAtLoad(tabbed)))
  }
  runtime.adoptLoadedState(restoreMarkdownPreviewsAtLoad(runtime.state, runtime.heldLayouts))
  // Imported snapshots cannot own the live hook server or write their source file.
  if (!imported) {
    // Finish interrupted blob installs; shell history waits for post-attach live-process evidence.
    parts.orcadBlobInstalls.installPendingOrcadMigrationReceivedBlobs()
    registerLoadedPaneIdentity(normalized, options.initialAuthorityState?.unboundPaneAliases ?? [])
    saveHookServerPaneIdentity(runtime, parts)
    const needsFullSave =
      normalized.changed ||
      runtime.load.needsSave ||
      adaptedProjectGroups ||
      sweptRepoIds.length > 0
    if (needsFullSave) {
      parts.scheduling.scheduleFullSave()
    } else if (movedReadMarks !== normalized.state) {
      parts.scheduling.scheduleSave(['ui'])
    }
    initializeLoadedDurableSessionDomains(runtime, loaded, runtime.state, documentExisted)
  }
  trackIndexedWorktreeMetaState(runtime.state)
  return { profileBornThisLoad: !imported && !documentExisted }
}

function saveHookServerPaneIdentity(runtime: StoreRuntimeState, { scheduling }: StoreParts): void {
  setMigrationUnsupportedPtyPersistenceListener((entries) => {
    runtime.state.migrationUnsupportedPtyEntries = entries
    scheduling.scheduleSave(['migrationUnsupportedPtyEntries'])
  })
  agentHookServer.setPaneKeyAliasPersistenceListener((entries) => {
    runtime.state.legacyPaneKeyAliasEntries = entries
    scheduling.scheduleSave(['legacyPaneKeyAliasEntries'])
  })
}
