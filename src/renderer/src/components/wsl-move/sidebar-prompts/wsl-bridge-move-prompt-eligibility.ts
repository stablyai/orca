/**
 * Which distros get the prompt to move their bridge projects (`\\wsl.localhost\…` projects run
 * from Windows) onto the distro's WSL host. Decided from state the window already holds: no WSL
 * call, host connect or poll, so evaluating it can never boot a distro.
 */
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '#shared/repository/repo-types'
import type { WslHostStatus } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  isWslDriveLegacyGitRepo,
  type WslDriveLegacyGitSetting
} from '#shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveHostPathConflicts } from '#shared/wsl-move/wsl-move-host-path-conflicts'
import {
  wslMoveOutsideFolders,
  type WslMoveRepoFolderFields
} from '#shared/wsl-move/wsl-move-repo-folders'
import { toWslDistroUncPath, type WslMappedDrive } from '#shared/wsl-move/wsl-mapped-drive-paths'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { wslMoveOrchestratorAnswerOf } from '#shared/wsl-move/wsl-move-orchestrator-answer'
import {
  isLocalFolder,
  isLocalRepo,
  wslMoveCatalogCandidates,
  wslMoveDistroOfPath
} from '../start-move/wsl-move-scope-rows'
import { wslMoveOrchestratorDistroKey } from '../move-status/wsl-move-orchestrator-status'

export type WslBridgeMovePromptInput = {
  /** The WSL hosts switch on, taking new work, with the host server files shipped. */
  enabled: boolean
  /** Main's per-distro records arrived; until then a "Not now" may not be read yet. */
  recordsLoaded: boolean
  records: Readonly<Record<string, WslMoveOrchestratorRecord>>
  repos: readonly (Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'> &
    WslMoveRepoFolderFields)[]
  folders: readonly Pick<
    FolderWorkspace,
    'id' | 'folderPath' | 'connectionId' | 'executionHostId'
  >[]
  settings: WslDriveLegacyGitSetting | null | undefined
  hostStatuses: readonly Pick<WslHostStatus, 'environmentId' | 'distro' | 'state'>[]
  environments: readonly Pick<PublicKnownRuntimeEnvironment, 'id' | 'orcadDeployment'>[]
  /** Keys (see `wslMoveOrchestratorDistroKey`) of distros whose project the user opened this session. */
  openedDistros: ReadonlySet<string>
  now: number
  /** The drives its projects' folders sit on that map into a distro. */
  mappedDrives?: readonly WslMappedDrive[]
  /** By repo id, the distro whose Git makes a drive-letter project's worktrees. */
  gitDistros?: ReadonlyMap<string, string>
}

export type WslBridgeMovePrompt = {
  distro: string
  projects: number
  /** The user's "Not now" lapsed, so the prompt says why it is back. */
  askedBefore?: true
}

/** Whether main stored the prompt's choice; a running move keeps the distro's state instead. */
export function wslBridgeChoiceRecorded(
  action: 'not-now' | 'decline',
  record: WslMoveOrchestratorRecord
): boolean {
  const { state } = record
  return action === 'not-now'
    ? state.kind === 'parked' && state.reason === 'not-now'
    : state.kind === 'parked' && state.cause === 'not-asked'
}

/** Only a distro with no move state, whose host couldn't be set up, or whose "Not now" lapsed, is asked. */
function recordAllowsPrompt(record: WslMoveOrchestratorRecord | undefined, now: number): boolean {
  // The answer outlives the state (a Restore leaves it pending): honour it first.
  const answer = record ? wslMoveOrchestratorAnswerOf(record) : undefined
  if (answer && (answer.choice === 'not-asked' || now < answer.until)) {
    return false
  }
  const state = record?.state
  if (!state || state.kind === 'idle' || state.kind === 'pending') {
    return true
  }
  // The host couldn't be set up: a distro without one has no host row to explain it.
  if (state.kind === 'backoff' && state.hostSetup) {
    return true
  }
  // Every other state is a choice, a move under way, or something the host row explains.
  return (
    state.kind === 'parked' &&
    state.reason === 'not-now' &&
    state.until !== undefined &&
    now >= state.until
  )
}

type WslBridgeCatalog = Pick<WslBridgeMovePromptInput, 'repos' | 'folders' | 'settings'>

/** A distro in first-seen spelling, and its bridge projects, movable or not. */
export type WslBridgeDistroProjects = { distro: string; projects: number }

/** Distros named by the catalog's bridge paths, by `wslMoveOrchestratorDistroKey`, in one walk. */
export function wslBridgeDistroProjects(
  catalog: WslBridgeCatalog
): Map<string, WslBridgeDistroProjects> {
  const distros = new Map<string, WslBridgeDistroProjects>()
  const entryFor = (path: string): WslBridgeDistroProjects | null => {
    // Windows-drive projects (`C:\…`, `\\wsl.localhost\<d>\mnt\c\…`) name no movable distro.
    const distro = wslMoveDistroOfPath(path)
    const key = distro ? wslMoveOrchestratorDistroKey(distro) : null
    if (!distro || !key) {
      return null
    }
    const entry = distros.get(key) ?? { distro, projects: 0 }
    distros.set(key, entry)
    return entry
  }
  for (const repo of catalog.repos) {
    const entry = entryFor(repo.path)
    if (entry && isLocalRepo(repo) && !isWslDriveLegacyGitRepo(catalog.settings, repo.id)) {
      entry.projects += 1
    }
  }
  for (const folder of catalog.folders) {
    const entry = entryFor(folder.folderPath)
    if (entry && isLocalFolder(folder)) {
      entry.projects += 1
    }
  }
  return distros
}

/**
 * The distro's bridge projects a move would take. Like the planner, it leaves out a repo whose
 * folder is already a different project on the distro's host (`hostIds`, as this window lists that
 * host's rows), that another project of the move names first, or that has folders outside the
 * distro: the move never takes those.
 */
export function wslBridgeMovableProjectCount(
  bridgeCatalog: WslBridgeCatalog,
  distro: string,
  hostIds: ReadonlySet<string>,
  /** Drives mapped into a distro: a project saved under one counts by its share path. */
  mappedDrives: readonly WslMappedDrive[] = [],
  gitDistros?: ReadonlyMap<string, string>
): number {
  const catalog: WslBridgeCatalog =
    mappedDrives.length === 0
      ? bridgeCatalog
      : {
          ...bridgeCatalog,
          repos: bridgeCatalog.repos.map((repo) => ({
            ...repo,
            path: toWslDistroUncPath(repo.path, mappedDrives)
          })),
          folders: bridgeCatalog.folders.map((folder) => ({
            ...folder,
            folderPath: toWslDistroUncPath(folder.folderPath, mappedDrives)
          }))
        }
  const candidates = wslMoveCatalogCandidates(catalog, distro)
  const hostRepos = catalog.repos.filter(
    (repo) => repo.executionHostId && hostIds.has(repo.executionHostId) && !repo.connectionId
  )
  // A repo the host holds under its own id is held, as in the planner: the move takes nothing.
  const heldIds = new Set(hostRepos.map((repo) => repo.id))
  // A mapped-drive repo can be on the legacy split list (it holds drive-letter repos), but the
  // planner moves it like any other, so the list only filters repos saved under their share path.
  const viaMappedDrive = new Set(
    bridgeCatalog.repos
      .filter((repo) => toWslDistroUncPath(repo.path, mappedDrives) !== repo.path)
      .map((repo) => repo.id)
  )
  const movable = new Set(
    candidates.repoIds.filter(
      (id) =>
        (viaMappedDrive.has(id) || !isWslDriveLegacyGitRepo(catalog.settings, id)) &&
        !heldIds.has(id)
    )
  )
  for (const repo of bridgeCatalog.repos) {
    if (
      movable.has(repo.id) &&
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      wslMoveOutsideFolders(repo, distro, mappedDrives, gitDistros?.get(repo.id))
    ) {
      movable.delete(repo.id)
    }
  }
  const conflicts = wslMoveHostPathConflicts(
    catalog.repos.filter(
      (repo) => movable.has(repo.id) && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    ),
    hostRepos,
    distro,
    []
  )
  return (
    [...movable].filter((id) => !conflicts.has(id)).length + candidates.folderWorkspaceIds.length
  )
}

/** Registered hosts count with no status too: the catalog still lists their saved rows. */
export function wslBridgeDistroHostIds(
  distro: string,
  hostStatuses: WslBridgeMovePromptInput['hostStatuses'],
  environments: WslBridgeMovePromptInput['environments']
): Set<string> {
  const key = wslMoveOrchestratorDistroKey(distro)
  const registered = environments
    .filter(isWslHostRuntimeEnvironment)
    .map(({ id, orcadDeployment }) => ({ environmentId: id, distro: orcadDeployment.distro }))
  return new Set(
    [...hostStatuses, ...registered]
      .filter((host) => wslMoveOrchestratorDistroKey(host.distro) === key)
      .map((host) => toRuntimeExecutionHostId(host.environmentId))
  )
}

// Before the registry's say (wslBridgeMovePromptsInRegistry), so a registry read never re-walks.
/** One prompt per distro that is awake, has bridge projects, and has no move state against it. */
export function wslBridgeMovePrompts(input: WslBridgeMovePromptInput): WslBridgeMovePrompt[] {
  if (!input.enabled || !input.recordsLoaded) {
    return []
  }
  const running = new Set(
    input.hostStatuses
      .filter((status) => status.state === 'ready')
      .map((status) => wslMoveOrchestratorDistroKey(status.distro))
  )
  const prompts: WslBridgeMovePrompt[] = []
  for (const [key, { distro }] of wslBridgeDistroProjects(input)) {
    // Never boots a distro: only one already running or whose project the user just opened.
    if (!running.has(key) && !input.openedDistros.has(key)) {
      continue
    }
    const record = input.records[key]
    if (!recordAllowsPrompt(record, input.now)) {
      continue
    }
    const hostIds = wslBridgeDistroHostIds(distro, input.hostStatuses, input.environments)
    const projects = wslBridgeMovableProjectCount(
      input,
      distro,
      hostIds,
      input.mappedDrives,
      input.gitDistros
    )
    if (projects > 0) {
      const askedBefore = record && wslMoveOrchestratorAnswerOf(record)?.choice === 'not-now'
      prompts.push({ distro, projects, ...(askedBefore ? { askedBefore } : {}) })
    }
  }
  return prompts
}

/** The prompts the registry allows: WSL 1 can't be a host, and an unregistered distro is gone. */
export function wslBridgeMovePromptsInRegistry(
  prompts: readonly WslBridgeMovePrompt[],
  registry: { registered: ReadonlySet<string>; wsl1: ReadonlySet<string> } | null
): readonly WslBridgeMovePrompt[] {
  if (!registry) {
    return prompts
  }
  return prompts.filter(({ distro }) => {
    const key = wslMoveOrchestratorDistroKey(distro)
    return registry.registered.has(key) && !registry.wsl1.has(key)
  })
}
