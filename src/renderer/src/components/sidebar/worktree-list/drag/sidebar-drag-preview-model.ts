import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import { getWorktreeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../../../../shared/repository/appearance/repo-badge-color'
import {
  repoMarkKey,
  resolveRepoMarkAppearances,
  type RepoMarkAppearance
} from '../../../../../../shared/repository/appearance/repo-mark-appearance'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { DraggedWorktreeCopies } from './dragged-worktree-copies'

export const MAX_SIDEBAR_DRAG_PREVIEW_FACES = 3

export type SidebarDragPreviewKind = 'bot' | 'group' | 'workspace'

export type SidebarDragPreviewEntry<T = unknown> = {
  id: string
  kind: SidebarDragPreviewKind
  /** Owning project key for workspace deduplication across multiple repos. */
  projectKey?: string
  data: T
}

export type SidebarDragPreviewCountNoun = 'bot' | 'group' | 'item' | 'workspace'

export type SidebarDragPreviewLabelSpec =
  | { kind: 'single'; title: string }
  | { kind: 'count'; noun: SidebarDragPreviewCountNoun; count: number }

export type WorkspaceDragPreviewBadge = {
  id: string
  projectKey: string
  appearance: RepoMarkAppearance
}

const FOLDER_FALLBACK_APPEARANCE: RepoMarkAppearance = {
  icon: { type: 'lucide', name: 'Folder' },
  color: DEFAULT_REPO_BADGE_COLOR
}

const HOME_FOLDER_APPEARANCE: RepoMarkAppearance = {
  icon: { type: 'lucide', name: 'House' },
  color: DEFAULT_REPO_BADGE_COLOR
}

/**
 * Picks up to `maxFaces` entries to display in the drag pill, always leading with `pressed`.
 * For multi-workspace drags, prioritizes distinct projects before repeating badges from one repo.
 */
export function selectDragPreviewEntries<T>(
  pressed: SidebarDragPreviewEntry<T>,
  selected: readonly SidebarDragPreviewEntry<T>[],
  maxFaces = MAX_SIDEBAR_DRAG_PREVIEW_FACES
): SidebarDragPreviewEntry<T>[] {
  if (maxFaces <= 0) {
    return []
  }
  const unique: SidebarDragPreviewEntry<T>[] = [pressed]
  const seenIds = new Set<string>([pressed.id])
  for (const entry of selected) {
    if (!seenIds.has(entry.id)) {
      seenIds.add(entry.id)
      unique.push(entry)
    }
  }
  if (unique.length <= 1 || maxFaces === 1) {
    return unique.slice(0, 1)
  }
  if (pressed.kind !== 'workspace') {
    return unique.slice(0, maxFaces)
  }
  const picked: SidebarDragPreviewEntry<T>[] = [pressed]
  const pickedIds = new Set<string>([pressed.id])
  const seenProjects = new Set<string>(pressed.projectKey ? [pressed.projectKey] : [])
  for (const entry of unique.slice(1)) {
    if (picked.length >= maxFaces) {
      break
    }
    if (entry.projectKey && !seenProjects.has(entry.projectKey)) {
      seenProjects.add(entry.projectKey)
      pickedIds.add(entry.id)
      picked.push(entry)
    }
  }
  for (const entry of unique.slice(1)) {
    if (picked.length >= maxFaces) {
      break
    }
    if (!pickedIds.has(entry.id)) {
      pickedIds.add(entry.id)
      picked.push(entry)
    }
  }
  return picked
}

/** Resolves the pill label: the dragged item's name for a single item, or a typed count for several. */
export function resolveDragPreviewLabel(args: {
  entries: readonly Pick<SidebarDragPreviewEntry, 'kind'>[]
  totalCount: number
  singleTitle: string
}): SidebarDragPreviewLabelSpec {
  if (args.totalCount <= 1) {
    return { kind: 'single', title: args.singleTitle }
  }
  const kinds = new Set(args.entries.map((entry) => entry.kind))
  if (kinds.size === 1) {
    const [only] = kinds
    if (only === 'workspace' || only === 'bot' || only === 'group') {
      return { kind: 'count', noun: only, count: args.totalCount }
    }
  }
  return { kind: 'count', noun: 'item', count: args.totalCount }
}

/** Resolves each dragged workspace's project badge appearance identically to the sidebar's RepoMark. */
export function resolveWorkspaceDragPreviewBadges(args: {
  pressedKey: string
  draggedCopies: DraggedWorktreeCopies
  worktrees: readonly Worktree[]
  repos: readonly Repo[]
  folderWorkspaces: readonly FolderWorkspace[]
  projectGroups?: readonly Pick<ProjectGroup, 'id' | 'createdFrom'>[]
  homeProjectGroupIds?: ReadonlySet<string>
}): {
  pressed: SidebarDragPreviewEntry<WorkspaceDragPreviewBadge>
  selected: SidebarDragPreviewEntry<WorkspaceDragPreviewBadge>[]
} {
  const homeGroupIds =
    args.homeProjectGroupIds ??
    new Set(
      (args.projectGroups ?? [])
        .filter((group) => group.createdFrom === 'thread-home')
        .map((group) => group.id)
    )
  const appearances = resolveRepoMarkAppearances(args.repos)
  const repoKeyByHostAndId = new Map<string, string>()
  for (const repo of args.repos) {
    repoKeyByHostAndId.set(repoMarkKey(repo), repoMarkKey(repo))
  }
  const normalizedWorktreeKey = (copy: Pick<Worktree, 'id' | 'hostId'>): string =>
    getWorktreeHostIdentity({ id: copy.id, hostId: getWorktreeExecutionHostId(copy, undefined) })

  const folderByHostKey = new Map<string, FolderWorkspace>()
  const worktreeByKey = new Map<string, Worktree>()
  for (const wt of args.worktrees) {
    worktreeByKey.set(normalizedWorktreeKey(wt), wt)
    worktreeByKey.set(getWorktreeHostIdentity(wt), wt)
  }
  for (const folder of args.folderWorkspaces) {
    const wt = folderWorkspaceToWorktree(folder)
    const normalized = normalizedWorktreeKey(wt)
    const raw = getWorktreeHostIdentity(wt)
    worktreeByKey.set(normalized, wt)
    worktreeByKey.set(raw, wt)
    folderByHostKey.set(normalized, folder)
    folderByHostKey.set(raw, folder)
  }

  const entryForKey = (
    key: string,
    copy?: Pick<Worktree, 'id' | 'hostId'>
  ): SidebarDragPreviewEntry<WorkspaceDragPreviewBadge> => {
    const lookupKey = copy ? normalizedWorktreeKey(copy) : key
    const wt = worktreeByKey.get(lookupKey) ?? worktreeByKey.get(key)
    const folder = folderByHostKey.get(lookupKey) ?? folderByHostKey.get(key)
    if (wt && !folder && wt.repoId) {
      const hostId = getWorktreeExecutionHostId(wt, undefined)
      const markKey = `${hostId}\0${wt.repoId}`
      const appearance = appearances.get(markKey)
      if (appearance) {
        return {
          id: key,
          kind: 'workspace',
          projectKey: repoKeyByHostAndId.get(markKey) ?? markKey,
          data: { id: key, projectKey: markKey, appearance }
        }
      }
    }
    const groupId = folder?.projectGroupId ?? wt?.repoId ?? key
    const isHome = Boolean(
      folder &&
      (homeGroupIds.has(folder.projectGroupId) || folder.projectGroupId.startsWith('home'))
    )
    const appearance = isHome ? HOME_FOLDER_APPEARANCE : FOLDER_FALLBACK_APPEARANCE
    const projectKey = `folder\0${groupId}`
    return {
      id: key,
      kind: 'workspace',
      projectKey,
      data: { id: key, projectKey, appearance }
    }
  }

  const pressed = entryForKey(args.pressedKey)
  const selected = args.draggedCopies.map((copy) =>
    entryForKey(getWorktreeHostIdentity(copy), copy)
  )
  return { pressed, selected }
}
