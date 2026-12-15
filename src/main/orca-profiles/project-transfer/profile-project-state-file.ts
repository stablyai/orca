import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../shared/orca-profiles/constants'
import { projectHostSetupProjectionFromRepos } from '../../../shared/project/host-setup/project-host-setup-projection'
import {
  normalizeProjectHostSetupRows,
  normalizeProjectRows
} from '../../../shared/project/catalog/project-catalog-row-normalization'
import { carryProjectStateThroughIdentityChange } from '../../../shared/project/catalog/project-identity-succession'
import { followProjectIdentitySuccession } from '../../../shared/project/catalog/project-identity-bindings'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { SparsePreset } from '../../../shared/worktree/create-types'
import type { RetiredNameRegistry } from '../../../shared/worktree/naming/retired-name-registry'
import '../profile-index-store'
import {
  NEW_PROFILE_WORKTREE_CARD_NOTICES,
  TELEMETRY_ONLY_PROFILE_COHORT_SEEDS,
  isTelemetryOnlyProfile,
  newProfileSeededState
} from '../../persistence/loading-store/profile-loading/new-profile-cohort-seeds'
import { getOrcaProfileDataFile, getOrcaProfileStateDatabaseFile } from '../profile-storage-paths'
import {
  importProfileStateJson,
  profileStateJsonMatchesAcceptance,
  readProfileStateSnapshot
} from '../../persistence/profile-state/documents/profile-state-documents'
import { readProfileStateRevision } from '../../persistence/profile-state/database/profile-state-revision'
import {
  openProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from '../../persistence/profile-state/database/profile-state-database'
import { parseProfileStateRoot } from '../../persistence/profile-state/documents/profile-state-document-validation'
import { assertProfileStateCanInitialize } from '../../persistence/profile-state/recovery/profile-state-recovery-required'
import { hasProfileStateDatabaseFiles } from '../../persistence/profile-state/database/profile-state-storage-classification'
import { ensureProfileStateAuthorityMarker } from '../../persistence/profile-state/database/profile-state-authority-marker'

export type ReadProfileStateResult = {
  state: PersistedState
  /** Snapshot revision; absent for legacy JSON. */
  revision?: number
  /** Exact compact snapshot JSON. */
  serialized?: string
}

export class AmbiguousProfileStateStorageError extends Error {
  readonly code = 'ambiguous_profile_state_storage' as const

  constructor(profileId: string, message?: string) {
    super(message ?? `Profile ${profileId} has both SQLite and legacy JSON state`)
    this.name = 'AmbiguousProfileStateStorageError'
  }
}

export type ProfileStateStorage = 'json' | 'sqlite'

export function profileStateStorage(profileId: string, userDataPath: string): ProfileStateStorage {
  const dataFile = getOrcaProfileDataFile(profileId, userDataPath)
  const databaseFile = getOrcaProfileStateDatabaseFile(profileId, userDataPath)
  const hasJson = existsSync(dataFile)
  const hasDatabase = hasProfileStateDatabaseFiles(databaseFile)
  if (hasJson && hasDatabase) {
    assertAcceptedLegacyJsonMirror(profileId, dataFile, databaseFile)
    return 'sqlite'
  }
  if (!hasDatabase) {
    assertProfileStateCanInitialize({ dataFile, databaseFile, profileId })
  }
  return hasDatabase ? 'sqlite' : 'json'
}

/** Accept SQLite beside retained JSON only when its marker matches that exact export; fail closed otherwise. */
function assertAcceptedLegacyJsonMirror(
  profileId: string,
  dataFile: string,
  databaseFile: string
): void {
  const rawJson = readFileSync(dataFile, 'utf-8')
  const opened = openProfileStateDatabaseReadOnly(databaseFile, profileId)
  try {
    if (!profileStateJsonMatchesAcceptance(opened.db, rawJson)) {
      throw new AmbiguousProfileStateStorageError(profileId)
    }
  } finally {
    opened.db.close()
  }
}

export function readProfileStateWithRevision(
  profileId: string,
  userDataPath: string
): ReadProfileStateResult {
  const storage = profileStateStorage(profileId, userDataPath)
  if (storage === 'json') {
    const dataFile = getOrcaProfileDataFile(profileId, userDataPath)
    const serialized = existsSync(dataFile) ? readFileSync(dataFile, 'utf-8') : undefined
    return { state: parseProfileState(serialized), ...(serialized ? { serialized } : {}) }
  }

  const databaseFile = getOrcaProfileStateDatabaseFile(profileId, userDataPath)
  const opened = openProfileStateDatabaseReadOnly(databaseFile, profileId)
  try {
    const snapshot = readProfileStateSnapshot(opened.db)
    return {
      state: parseProfileState(snapshot.json),
      revision: snapshot.revision,
      serialized: snapshot.json
    }
  } finally {
    opened.db.close()
  }
}

function parseProfileState(rawJson: string | undefined): PersistedState {
  if (rawJson === undefined) {
    return structuredClone(newProfileSeededState())
  }
  return normalizeProfileProjectState(parseProfileStateRoot(rawJson))
}

export function normalizeProfileProjectState(parsed: Partial<PersistedState>): PersistedState {
  const defaults = getDefaultPersistedState(homedir())
  const {
    uiLanguagePortugueseMigrationApplied: _migrationApplied,
    nestedWorkerMaxDepthDefaultedToFour: _depthMigrated,
    nativeChatAutoContinueAfterUsageLimitDefaultedOn: _autoContinueMigrated,
    artifactSharingEnabled: _artifactSharingEnabled,
    // The loader derives floatingTerminalEnabled from these two and the cohort, so a missing value
    // must stay missing instead of becoming the new default's false.
    floatingTerminalDefaultedForAllUsers: _floatingTerminalDefaulted,
    floatingTerminalEnabled: _floatingTerminalEnabled,
    // Same for the Mobile item: the loader keeps it shown for an existing profile without a choice.
    showMobileButton: _showMobileButton,
    // Same for App rail and Activity Center: the loader keeps them off for an existing profile without a choice.
    experimentalAppRail: _experimentalAppRail,
    experimentalActivityCenter: _experimentalActivityCenter,
    // Same for card v2: the loader keeps an existing profile on its saved style without a choice.
    experimentalWorktreeCardV2: _experimentalWorktreeCardV2,
    ...settingsDefaults
  } = defaults.settings
  // Whole-root provenance: only a never-loaded secondary profile is new.
  const telemetryOnly = isTelemetryOnlyProfile(parsed)
  const cohortSeeds = telemetryOnly ? TELEMETRY_ONLY_PROFILE_COHORT_SEEDS : {}
  return rebuildRepoBackedProjectState({
    ...defaults,
    ...parsed,
    repos: arrayOrEmpty<Repo>(parsed.repos),
    // Inactive-profile JSON is untrusted; normalize rows before importing them.
    projects: normalizeProjectRows(arrayOrEmpty<Project>(parsed.projects)),
    projectHostSetups: normalizeProjectHostSetupRows(
      arrayOrEmpty<ProjectHostSetup>(parsed.projectHostSetups)
    ),
    projectGroups: arrayOrEmpty(parsed.projectGroups),
    folderWorkspaces: arrayOrEmpty(parsed.folderWorkspaces),
    sparsePresetsByRepo: recordOrEmpty<SparsePreset[]>(parsed.sparsePresetsByRepo),
    retiredWorktreeNamesByRepo: recordOrEmpty<RetiredNameRegistry>(
      parsed.retiredWorktreeNamesByRepo
    ),
    retiredWorktreeNamesByNamespace: recordOrEmpty<RetiredNameRegistry>(
      parsed.retiredWorktreeNamesByNamespace
    ),
    worktreeMeta: recordOrEmpty(parsed.worktreeMeta),
    worktreeLineageById: recordOrEmpty(parsed.worktreeLineageById),
    workspaceLineageByChildKey: recordOrEmpty(parsed.workspaceLineageByChildKey),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: floatingTerminalEnabled may stay absent; the loader re-derives it on first load.
    settings: (isRecord(parsed.settings)
      ? { ...settingsDefaults, ...cohortSeeds, ...parsed.settings }
      : { ...settingsDefaults, ...cohortSeeds }) as PersistedState['settings'],
    ui: {
      ...defaults.ui,
      ...(telemetryOnly ? NEW_PROFILE_WORKTREE_CARD_NOTICES : recordOrEmpty(parsed.ui))
    },
    githubCache: isRecord(parsed.githubCache)
      ? {
          pr: recordOrEmpty(parsed.githubCache.pr),
          issue: recordOrEmpty(parsed.githubCache.issue)
        }
      : defaults.githubCache,
    workspaceSession: isRecord(parsed.workspaceSession)
      ? { ...getDefaultWorkspaceSession(), ...parsed.workspaceSession }
      : defaults.workspaceSession,
    workspaceSessionsByHostId: isRecord<WorkspaceSessionState>(parsed.workspaceSessionsByHostId)
      ? parsed.workspaceSessionsByHostId
      : {},
    sshTargets: arrayOrEmpty(parsed.sshTargets),
    sshRemotePtyLeases: arrayOrEmpty(parsed.sshRemotePtyLeases),
    migrationUnsupportedPtyEntries: arrayOrEmpty(parsed.migrationUnsupportedPtyEntries),
    legacyPaneKeyAliasEntries: arrayOrEmpty(parsed.legacyPaneKeyAliasEntries),
    automations: arrayOrEmpty(parsed.automations),
    automationRuns: arrayOrEmpty(parsed.automationRuns),
    onboarding: isRecord(parsed.onboarding)
      ? { ...defaults.onboarding, ...parsed.onboarding }
      : defaults.onboarding,
    featureInteractionTelemetryBuckets: isRecord(parsed.featureInteractionTelemetryBuckets)
      ? parsed.featureInteractionTelemetryBuckets
      : defaults.featureInteractionTelemetryBuckets
  })
}

function isRecord<T>(value: unknown): value is Record<string, T> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function arrayOrEmpty<T>(value: unknown): T[] {
  return Array.isArray(value) ? value : []
}

function recordOrEmpty<T>(value: unknown): Record<string, T> {
  return isRecord<T>(value) ? value : {}
}

export function readProfileState(profileId: string, userDataPath: string): PersistedState {
  return readProfileStateWithRevision(profileId, userDataPath).state
}

export function writeProfileState(
  profileId: string,
  userDataPath: string,
  state: PersistedState,
  options: { expectedRevision?: number } = {}
): void {
  writeSerializedProfileState(profileId, userDataPath, JSON.stringify(state), options)
}

/** Preserve validated projection bytes exactly in SQLite. */
export function writeSerializedProfileState(
  profileId: string,
  userDataPath: string,
  serialized: string,
  options: { expectedRevision?: number } = {}
): void {
  if (profileStateStorage(profileId, userDataPath) !== 'sqlite') {
    throw new Error('Profile transfer write requires an established SQLite participant')
  }
  const databaseFile = getOrcaProfileStateDatabaseFile(profileId, userDataPath)
  const opened = openProfileStateDatabase(databaseFile, profileId)
  try {
    ensureProfileStateAuthorityMarker(databaseFile)
    importProfileStateJson(opened.db, serialized, {
      expectedRevision: options.expectedRevision ?? readProfileStateRevision(opened.db)
    })
  } finally {
    opened.db.close()
  }
}

function isRepoBackedProjectHostSetup(
  setup: ProjectHostSetup,
  currentRepoIds: ReadonlySet<string>
): boolean {
  return Boolean(setup.repoId && currentRepoIds.has(setup.repoId))
}

export function rebuildRepoBackedProjectState(state: PersistedState): PersistedState {
  const projection = projectHostSetupProjectionFromRepos(state.repos)
  const succession = carryProjectStateThroughIdentityChange(projection, state)
  const currentRepoIds = new Set(state.repos.map((repo) => repo.id))
  const projectedProjectIds = new Set(projection.projects.map((project) => project.id))
  const projectedSetupIds = new Set(projection.setups.map((setup) => setup.id))
  const independentSetups = state.projectHostSetups
    .filter((setup) => {
      if (projectedSetupIds.has(setup.id)) {
        return false
      }
      return !isRepoBackedProjectHostSetup(setup, currentRepoIds)
    })
    // Follow derived project-ID changes so no ghost setup row survives.
    .map((setup) => {
      const remappedProjectId = succession.remappedProjectIds.get(setup.projectId)
      return remappedProjectId ? { ...setup, projectId: remappedProjectId } : setup
    })
  const independentProjectIds = new Set(independentSetups.map((setup) => setup.projectId))
  const independentProjects = state.projects
    .filter(
      (project) =>
        (project.isStandalone || independentProjectIds.has(project.id)) &&
        !projectedProjectIds.has(project.id)
    )
    .map((project) => ({
      ...project,
      sourceRepoIds: project.sourceRepoIds.filter((repoId) => currentRepoIds.has(repoId))
    }))
  const projects = [...succession.projects, ...independentProjects]
  return {
    ...state,
    projects,
    projectHostSetups: [...projection.setups, ...independentSetups],
    ...followProjectIdentitySuccession(state, succession, projects)
  }
}
