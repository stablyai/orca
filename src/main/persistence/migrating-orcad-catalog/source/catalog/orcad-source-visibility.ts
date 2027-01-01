import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'

import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { OrcadMigrationSourceCutover } from '#shared/orcad-migration/orcad-migration-source-cutover'
import type { Repo } from '#shared/repository/repo-types'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../../loading-store/store'
import {
  orcadSourceFolderWorkspaceIds,
  orcadSourceTargetIdsForFolder,
  projectGroupBelongsToAnyOrcadSource,
  repoBelongsToAnyOrcadSource
} from './orcad-source-ownership'

import { listOrcadMigrationSourceCutovers } from '../../cutover-journals/orcad-migration-cutover-journal'
import { orderMigrationJournalChain } from '../../cutover-journals/migration-journal-directory'
import {
  withoutWslMovedFolderWorkspaces,
  withoutWslMovedRepos
} from '../../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { withoutWslEmptiedProjectGroups } from '../../../moving-wsl-projects/quiescence/wsl-move-emptied-project-groups'

export const appUserDataPath = (): string => getAppEnvironment().getPath('userData')

export type CatalogStore = Pick<Store, 'getFolderWorkspaces' | 'getProjectGroups' | 'getRepos'>

type MovedBots = { parts?: { bots?: Pick<Store['parts']['bots'], 'getBotDepartures'> } }

/** The home of a bot that another computer has now reads as archived: lists leave it out, and a chat still
 *  open in it can go along to the new computer. */
function movedBotHomesArchived(store: MovedBots, folders: FolderWorkspace[]): FolderWorkspace[] {
  const moved = new Set(
    store.parts?.bots?.getBotDepartures().map(([, { bot }]) => bot?.folderWorkspaceId)
  )
  return moved.size === 0
    ? folders
    : folders.map((folder) => (moved.has(folder.id) ? { ...folder, isArchived: true } : folder))
}

/** Delay journal reads until a host is fenced; scan the journal directory once across all fenced targets. */
export function hiddenRetainedSourceTargetIds(
  getUserDataPath: () => string,
  targets: readonly SshTarget[],
  options?: { readonly hideJournalLessFenced?: boolean }
): string[] {
  const fenced = targets.filter((target) => target.orcadFence && !target.orcadFence.sourceChangedAt)
  if (fenced.length === 0) {
    return []
  }
  let cutovers: OrcadMigrationSourceCutover[]
  try {
    cutovers = listOrcadMigrationSourceCutovers(getUserDataPath())
  } catch {
    return fenced.map((target) => target.id) // An unreadable journal keeps every fenced host hidden.
  }
  const cutoversByTargetId = new Map<string, OrcadMigrationSourceCutover[]>()
  for (const cutover of cutovers) {
    const list = cutoversByTargetId.get(cutover.sshTargetId)
    if (list) {
      list.push(cutover)
    } else {
      cutoversByTargetId.set(cutover.sshTargetId, [cutover])
    }
  }
  const hidden: string[] = []
  for (const target of fenced) {
    let head: OrcadMigrationSourceCutover | null
    try {
      const chain = orderMigrationJournalChain(
        cutoversByTargetId.get(target.id) ?? [],
        (detail) => new Error(detail),
        `SSH target ${target.id}`
      )
      head = chain.at(-1) ?? null
    } catch {
      hidden.push(target.id)
      continue
    }
    if (
      (head !== null &&
        (head.phase === 'destination-committed' ||
          head.phase === 'source-retired' ||
          head.destinationEnvironmentId !== target.orcadFence!.environmentId)) ||
      (options?.hideJournalLessFenced === true && head === null && !target.orcadProvisioning)
    ) {
      hidden.push(target.id)
    }
  }
  return hidden
}

/** Freeze fenced ssh: partitions: renderer saves could mutate in-flight source or strip retained rows after commit. */
export function isFrozenOrcadSourceSessionPartition(
  store: Pick<Store, 'getSshTarget'>,
  hostId: string | null | undefined
): boolean {
  const parsed = parseExecutionHostId(hostId)
  const fence = parsed?.kind === 'ssh' ? store.getSshTarget(parsed.targetId)?.orcadFence : undefined
  return fence !== undefined && !fence.sourceChangedAt
}

export function visibleRepos(
  store: CatalogStore & Pick<Store, 'getSshTargets'>,
  getUserDataPath = appUserDataPath
): Repo[] {
  return reposShownWith(
    store.getRepos(),
    new Set(hiddenRetainedSourceTargetIds(getUserDataPath, store.getSshTargets()))
  )
}

function reposShownWith(allRepos: Repo[], hiddenTargets: ReadonlySet<string>): Repo[] {
  const repos = withoutWslMovedRepos(allRepos)
  if (hiddenTargets.size === 0) {
    return repos
  }
  return repos.filter((repo) => !repoBelongsToAnyOrcadSource(repo, hiddenTargets))
}

function projectGroupsShownWith(
  store: CatalogStore,
  hiddenTargets: ReadonlySet<string>,
  allRepos?: Repo[]
): ProjectGroup[] {
  const groups = withoutWslEmptiedProjectGroups(store.getProjectGroups(), () => ({
    repos: allRepos ?? store.getRepos(),
    folderWorkspaces: store.getFolderWorkspaces()
  }))
  if (hiddenTargets.size === 0) {
    return groups
  }
  return groups.filter((group) => !projectGroupBelongsToAnyOrcadSource(group, hiddenTargets))
}

/** Keep local groups that still contain a shown project or never held a moved one. */
export function visibleProjectGroups(
  store: CatalogStore & Pick<Store, 'getSshTargets'>,
  getUserDataPath = appUserDataPath
): ProjectGroup[] {
  const hidden = new Set(hiddenRetainedSourceTargetIds(getUserDataPath, store.getSshTargets()))
  return projectGroupsShownWith(store, hidden)
}

export function visibleFolderWorkspaces(
  store: CatalogStore & Pick<Store, 'getSshTargets'> & MovedBots,
  getUserDataPath = appUserDataPath
): FolderWorkspace[] {
  const hidden = hiddenRetainedSourceTargetIds(getUserDataPath, store.getSshTargets())
  const folderWorkspaces = movedBotHomesArchived(
    store,
    withoutWslMovedFolderWorkspaces(store.getFolderWorkspaces())
  )
  if (hidden.length === 0) {
    return folderWorkspaces
  }
  const state = {
    repos: store.getRepos(),
    projectGroups: store.getProjectGroups(),
    folderWorkspaces
  }
  const hiddenIds = new Set(
    hidden.flatMap((targetId) => [...orcadSourceFolderWorkspaceIds(state, targetId)])
  )
  return folderWorkspaces.filter((workspace) => !hiddenIds.has(workspace.id))
}

/** One listed folder by id: a keyed read that resolves only this row's host, never the whole catalog's. */
export function visibleFolderWorkspace(
  store: CatalogStore &
    Pick<Store, 'getFolderWorkspace' | 'getProjectGroup' | 'getSshTargets'> &
    MovedBots,
  folderWorkspaceId: string,
  getUserDataPath = appUserDataPath
): FolderWorkspace | null {
  const saved = store.getFolderWorkspace(folderWorkspaceId)
  const [row] = saved ? movedBotHomesArchived(store, withoutWslMovedFolderWorkspaces([saved])) : []
  if (!row) {
    return null
  }
  const fenced = store.getSshTargets().filter((target) => target.orcadFence)
  if (fenced.length === 0) {
    return row
  }
  const group = store.getProjectGroup(row.projectGroupId)
  // Why: only legacy rows without a stamped host infer it from the whole group tree and repos.
  const legacy = !parseExecutionHostId(row.executionHostId)
  const owners = orcadSourceTargetIdsForFolder(
    {
      repos: legacy ? store.getRepos() : [],
      projectGroups: legacy ? store.getProjectGroups() : group ? [group] : [],
      folderWorkspaces: [row]
    },
    row,
    group?.connectionId
  )
  // Why only owners: other fenced targets' journals can't hide this row.
  const candidates = fenced.filter((target) => owners.includes(target.id))
  return hiddenRetainedSourceTargetIds(getUserDataPath, candidates).length > 0 ? null : row
}

function projectHostSetupsShownWith(
  setups: ProjectHostSetup[],
  allRepos: Repo[],
  shownRepos: Repo[],
  hiddenTargets: ReadonlySet<string>
): ProjectHostSetup[] {
  if (setups.length === 0 || (hiddenTargets.size === 0 && shownRepos.length === allRepos.length)) {
    return setups
  }
  const rowKey = (hostId: string, repoId: string): string => `${hostId}\0${repoId}`
  const shownKeys = new Set(shownRepos.map((repo) => rowKey(getRepoExecutionHostId(repo), repo.id)))
  const hiddenKeys = new Set(
    allRepos
      .map((repo) => rowKey(getRepoExecutionHostId(repo), repo.id))
      .filter((key) => !shownKeys.has(key))
  )
  return setups.filter((setup) => {
    if (setup.repoId && hiddenKeys.has(rowKey(setup.hostId, setup.repoId))) {
      return false
    }
    // Repo-less placeholders have no row to follow, so the hidden host decides for them.
    const host = parseExecutionHostId(setup.hostId)
    return !(host?.kind === 'ssh' && hiddenTargets.has(host.targetId))
  })
}

/** Hide setups with their source repo rows so managed server listings do not duplicate same-id setups (#30859). */
export function visibleProjectHostSetups(
  store: CatalogStore & Pick<Store, 'getProjectHostSetups' | 'getSshTargets'>,
  getUserDataPath = appUserDataPath
): ProjectHostSetup[] {
  const setups = store.getProjectHostSetups()
  if (setups.length === 0) {
    return setups
  }
  const hiddenTargets = new Set(
    hiddenRetainedSourceTargetIds(getUserDataPath, store.getSshTargets())
  )
  const allRepos = store.getRepos()
  const shownRepos = reposShownWith(allRepos, hiddenTargets)
  return projectHostSetupsShownWith(setups, allRepos, shownRepos, hiddenTargets)
}

/** Compute visible repos, groups and setups with one retained-source visibility pass. */
export function visibleProjectCatalog(
  store: CatalogStore & Pick<Store, 'getProjectHostSetups' | 'getSshTargets'>,
  getUserDataPath = appUserDataPath,
  precomputedHiddenTargets?: readonly string[]
): { repos: Repo[]; projectGroups: ProjectGroup[]; setups: ProjectHostSetup[] } {
  const hiddenTargets = new Set(
    precomputedHiddenTargets ??
      hiddenRetainedSourceTargetIds(getUserDataPath, store.getSshTargets())
  )
  const allRepos = store.getRepos()
  const repos = reposShownWith(allRepos, hiddenTargets)
  const projectGroups = projectGroupsShownWith(store, hiddenTargets, allRepos)
  const setups = projectHostSetupsShownWith(
    store.getProjectHostSetups(),
    allRepos,
    repos,
    hiddenTargets
  )
  return { repos, projectGroups, setups }
}
