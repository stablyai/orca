import type { Repo } from '../../../../../src/shared/repository/repo-types'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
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
import { getRepoHostIdentity } from '../../../../../src/shared/repository/repo-host-identity'
import { translate, type Translate } from '../../../i18n/mobile-i18n'
import { isSameMobileWorkspaceRepo } from '../../../worktree/repositories/new-workspace-dialog-repo-selection'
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

function getCheckoutOptionId(repo: WorkspaceRepo): string {
  return `project-checkout:${getRepoHostIdentity(repo)}`
}

/** Same-host checkouts of one project; each gets its own row, as in the desktop's picker. */
function getSameHostCheckoutOptionIds(repos: readonly WorkspaceRepo[]): Set<string> {
  const idsByProjectHost = new Map<string, Set<string>>()
  for (const repo of repos) {
    const key = JSON.stringify([getProjectIdentityKey(repo), getRepoExecutionHostId(repo)])
    const ids = idsByProjectHost.get(key) ?? new Set<string>()
    idsByProjectHost.set(key, ids.add(getCheckoutOptionId(repo)))
  }
  return new Set([...idsByProjectHost.values()].flatMap((ids) => (ids.size > 1 ? [...ids] : [])))
}

export function buildNewWorkspaceProjectOptions<TRepo extends WorkspaceRepo>(
  repos: readonly TRepo[],
  preferredHostId?: ExecutionHostId | null,
  t: Translate = translate,
  hostLabelById?: ReadonlyMap<ExecutionHostId, string>
): NewWorkspaceProjectOption<TRepo>[] {
  const canonicalPreferredHost = preferredHostId ? canonicalExecutionHostId(preferredHostId) : null
  const options = new Map<string, NewWorkspaceProjectOption<TRepo>>()
  const hostIdsByProject = new Map<string, Set<string>>()
  const checkoutOptionIds = getSameHostCheckoutOptionIds(repos)
  for (const repo of repos) {
    const checkoutId = getCheckoutOptionId(repo)
    if (checkoutOptionIds.has(checkoutId)) {
      options.set(checkoutId, { id: checkoutId, label: repo.displayName, repo })
      continue
    }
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
    if (checkoutOptionIds.has(option.id)) {
      const target = getNewWorkspaceRunTarget(option.repo, t, null, hostLabelById)
      const isLocal = target.hostId === LOCAL_EXECUTION_HOST_ID
      return { ...option, detail: isLocal ? target.detail : `${target.label} · ${target.detail}` }
    }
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

/** The picker row for the picked repo: its own checkout row when it has one, else its project's. */
export function getSelectedNewWorkspaceProjectOption<TRepo extends WorkspaceRepo>(
  options: readonly NewWorkspaceProjectOption<TRepo>[],
  selectedRepo: TRepo | null
): NewWorkspaceProjectOption<TRepo> | null {
  if (!selectedRepo) {
    return null
  }
  const checkoutId = getCheckoutOptionId(selectedRepo)
  const projectId = getProjectIdentityKey(selectedRepo)
  return (
    options.find((option) => option.id === checkoutId) ??
    options.find((option) => option.id === projectId) ??
    null
  )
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
  const optionIds = new Set(options.map((option) => option.id))
  const latestByOptionId = new Map<string, number>()
  for (const repo of repos) {
    // A clone with its own row ranks by its own activity, not its project's.
    const checkoutId = getCheckoutOptionId(repo)
    const optionId = optionIds.has(checkoutId) ? checkoutId : getProjectIdentityKey(repo)
    for (const row of rowsByRepoId.get(repo.id) ?? []) {
      const at = row.lastActivityAt ?? 0
      if (isActivityOfRepo(row, repo) && at > (latestByOptionId.get(optionId) ?? 0)) {
        latestByOptionId.set(optionId, at)
      }
    }
  }
  const active = options.filter((option) => (latestByOptionId.get(option.id) ?? 0) > 0)
  active.sort((a, b) =>
    compareRecentRank(
      { hasActivity: true, ts: latestByOptionId.get(a.id) ?? 0 },
      { hasActivity: true, ts: latestByOptionId.get(b.id) ?? 0 }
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
  selectedRepo: TRepo | null,
  t: Translate,
  localPlatform: NodeJS.Platform | null = null,
  hostLabelById?: ReadonlyMap<ExecutionHostId, string>
): NewWorkspaceRunTargetOption<TRepo>[] {
  if (!selectedRepo) {
    return []
  }
  const projectId = getProjectIdentityKey(selectedRepo)
  const options = new Map<string, NewWorkspaceRunTargetOption<TRepo>>()
  for (const repo of repos) {
    if (getProjectIdentityKey(repo) !== projectId) {
      continue
    }
    const hostId = getRepoExecutionHostId(repo)
    // A host with several checkouts shows the picked one; the project picker lists the others.
    if (!options.has(hostId) || isSameMobileWorkspaceRepo(repo, selectedRepo)) {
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
