import type { Repo } from '../../../../../src/shared/repository/repo-types'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import {
  getProjectIdentityKey,
  getProjectProviderIdentity
} from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import { compareRecentRank } from '../../../../../src/shared/sidebar-list/sections/project-section-order'
import type {
  PickerListItem,
  PickerListSection
} from '../../../components/sheets/picker-list-entries'
import { translate, type Translate } from '../../../i18n/mobile-i18n'
import { getTranslatedHostContextLabel } from '../../../worktree/row-presentation/worktree-host-context-labels'

/** Below this count a project list is scannable without section headers; matches desktop ProjectCombobox. */
export const PROJECT_PICKER_SECTION_THRESHOLD = 6
export const PROJECT_PICKER_RECENT_LIMIT = 3

type WorkspaceRepo = Pick<Repo, 'id' | 'displayName' | 'path'> &
  Partial<
    Pick<Repo, 'connectionId' | 'executionHostId' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'>
  >

export type NewWorkspaceProjectOption<TRepo extends WorkspaceRepo> = {
  id: string
  label: string
  detail?: string
  repo: TRepo
}

export type NewWorkspaceRunTargetOption<TRepo extends WorkspaceRepo> = {
  id: string
  hostId: ExecutionHostId
  label: string
  detail: string
  repo: TRepo
}

export function buildNewWorkspaceProjectOptions<TRepo extends WorkspaceRepo>(
  repos: readonly TRepo[],
  preferredHostId?: ExecutionHostId | null,
  t: Translate = translate
): NewWorkspaceProjectOption<TRepo>[] {
  const canonicalPreferredHost = preferredHostId ? canonicalExecutionHostId(preferredHostId) : null
  const options = new Map<string, NewWorkspaceProjectOption<TRepo>>()
  const hostIdsByProject = new Map<string, Set<string>>()
  for (const repo of repos) {
    const id = getProjectIdentityKey(repo)
    const hostId = getRepoExecutionHostId(repo)
    const hostIds = hostIdsByProject.get(id) ?? new Set<string>()
    hostIds.add(hostId)
    hostIdsByProject.set(id, hostIds)
    const existing = options.get(id)
    if (
      !existing ||
      (canonicalPreferredHost &&
        canonicalExecutionHostId(hostId) === canonicalPreferredHost &&
        canonicalExecutionHostId(getRepoExecutionHostId(existing.repo)) !== canonicalPreferredHost)
    ) {
      options.set(id, {
        id,
        label: repo.displayName,
        repo
      })
    }
  }
  return [...options.values()].map((option) => {
    const providerIdentity = getProjectProviderIdentity(option.repo)
    const providerDetail = providerIdentity
      ? `${providerIdentity.owner}/${providerIdentity.repo}`
      : ''
    const hostCount = hostIdsByProject.get(option.id)?.size ?? 0
    const detail =
      providerDetail ||
      (hostCount > 1
        ? t('newWorkspace.projectTargets.hostsConfigured', '{{count}} hosts configured', {
            count: hostCount
          })
        : '')
    return detail ? { ...option, detail } : option
  })
}

export type NewWorkspaceProjectActivity = {
  repoId: string
  hostId?: string
  lastActivityAt?: number
  isArchived?: boolean
}

// A repo id names one repo per host, so a row counts only for the repo on the host that listed it.
function isActivityOfRepo(row: NewWorkspaceProjectActivity, repo: WorkspaceRepo): boolean {
  if (row.repoId !== repo.id) {
    return false
  }
  const repoHostId = getRepoExecutionHostId(repo)
  if (row.hostId) {
    return canonicalExecutionHostId(row.hostId) === canonicalExecutionHostId(repoHostId)
  }
  // Desktop catalog rows omit hostId; relayed server rows always carry one.
  return parseExecutionHostId(repoHostId)?.kind !== 'runtime'
}

/** Project IDs with active workspace activity ordered newest-first, matching sidebar Recent order. */
export function getRecentNewWorkspaceProjectIds<
  TOption extends { id: string },
  TRepo extends WorkspaceRepo
>(
  options: readonly TOption[],
  repos: readonly TRepo[],
  worktrees: readonly NewWorkspaceProjectActivity[]
): string[] {
  const rowsByRepoId = new Map<string, NewWorkspaceProjectActivity[]>()
  for (const row of worktrees) {
    if (!row.isArchived && (row.lastActivityAt ?? 0) > 0) {
      const rows = rowsByRepoId.get(row.repoId)
      if (rows) {
        rows.push(row)
      } else {
        rowsByRepoId.set(row.repoId, [row])
      }
    }
  }
  const latestByProjectId = new Map<string, number>()
  for (const repo of repos) {
    const projectId = getProjectIdentityKey(repo)
    for (const row of rowsByRepoId.get(repo.id) ?? []) {
      const at = row.lastActivityAt ?? 0
      if (isActivityOfRepo(row, repo) && at > (latestByProjectId.get(projectId) ?? 0)) {
        latestByProjectId.set(projectId, at)
      }
    }
  }
  const active = options.filter((option) => (latestByProjectId.get(option.id) ?? 0) > 0)
  active.sort((a, b) =>
    compareRecentRank(
      { hasActivity: true, ts: latestByProjectId.get(a.id) ?? 0 },
      { hasActivity: true, ts: latestByProjectId.get(b.id) ?? 0 }
    )
  )
  return active.map((option) => option.id)
}

/** Places options named in orderedIds first; remaining options follow in their original order. */
export function orderNewWorkspaceProjectsByIds<TOption extends { id: string }>(
  options: readonly TOption[],
  orderedIds: readonly string[]
): TOption[] {
  if (orderedIds.length === 0) {
    return [...options]
  }
  const position = new Map(orderedIds.map((id, index) => [id, index]))
  const positionOf = (option: TOption) => position.get(option.id) ?? orderedIds.length
  return [...options].sort((a, b) => positionOf(a) - positionOf(b))
}

/** Splits long project lists into Recent (up to 3), Projects, and Folders; below threshold stays flat. */
export function buildNewWorkspaceProjectSections<
  TProject extends PickerListItem,
  TGroup extends PickerListItem
>(input: {
  projectItems: readonly TProject[]
  groupItems: readonly TGroup[]
  recentProjectIds: readonly string[]
  labels: { recent: string; projects: string; folders: string }
}): PickerListSection<TProject | TGroup>[] | undefined {
  if (input.projectItems.length + input.groupItems.length < PROJECT_PICKER_SECTION_THRESHOLD) {
    return undefined
  }
  const projectById = new Map(input.projectItems.map((item) => [item.id, item]))
  const recent: TProject[] = []
  const recentIds = new Set<string>()
  for (const id of input.recentProjectIds) {
    if (recent.length >= PROJECT_PICKER_RECENT_LIMIT) {
      break
    }
    const item = projectById.get(id)
    if (item && !recentIds.has(id)) {
      recent.push(item)
      recentIds.add(id)
    }
  }
  const remainingProjects = input.projectItems.filter((item) => !recentIds.has(item.id))
  const sections: PickerListSection<TProject | TGroup>[] = [
    { id: 'recent', title: input.labels.recent, items: recent },
    { id: 'projects', title: input.labels.projects, items: remainingProjects },
    { id: 'folders', title: input.labels.folders, items: input.groupItems }
  ]
  return sections.filter((section) => section.items.length > 0)
}

/** The bare host label, as the desktop's picker shows; this computer's built-in name is translated. */
export function getNewWorkspaceRunTarget(
  repo: WorkspaceRepo,
  t: Translate,
  localPlatform: NodeJS.Platform | null = null,
  hostLabelById?: ReadonlyMap<ExecutionHostId, string>
): {
  hostId: ExecutionHostId
  label: string
  detail: string
} {
  const hostId = getRepoExecutionHostId(repo)
  return {
    hostId,
    label: getTranslatedHostContextLabel(hostId, { hostLabelById, hostPlatform: localPlatform }, t),
    detail: repo.path
  }
}

export function buildNewWorkspaceRunTargetOptions<TRepo extends WorkspaceRepo>(
  repos: readonly TRepo[],
  projectId: string | null,
  t: Translate,
  localPlatform: NodeJS.Platform | null = null,
  hostLabelById?: ReadonlyMap<ExecutionHostId, string>
): NewWorkspaceRunTargetOption<TRepo>[] {
  if (!projectId) {
    return []
  }
  const options = new Map<string, NewWorkspaceRunTargetOption<TRepo>>()
  for (const repo of repos) {
    if (getProjectIdentityKey(repo) !== projectId) {
      continue
    }
    const hostId = getRepoExecutionHostId(repo)
    if (!options.has(hostId)) {
      // Keyed by host: a repo id names one repo per host, so two hosts can share one.
      options.set(hostId, {
        id: hostId,
        ...getNewWorkspaceRunTarget(repo, t, localPlatform, hostLabelById),
        repo
      })
    }
  }
  return [...options.values()]
}
