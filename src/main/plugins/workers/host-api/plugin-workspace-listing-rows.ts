import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { PluginHostResult } from '../../../../shared/plugins/workers/plugin-host-api'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  PLUGIN_WORKSPACE_LIST_LIMIT,
  pluginWorkspaceId
} from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

export type PluginWorkspaceRow = PluginHostResult<'workspace.list'>['workspaces'][number]

// The parts of each runtime answer `workspace.list` and `project.list` read; the rest is dropped.
const worktreeListAnswer = lazyZodSchema(() =>
  z.object({
    worktrees: z.array(
      z.object({
        id: z.string(),
        repoId: z.string(),
        displayName: z.string(),
        path: z.string(),
        branch: z.string().optional(),
        hostId: z.string().optional(),
        identity: z.object({ key: z.string() }).optional()
      })
    ),
    totalCount: z.number().optional(),
    truncated: z.boolean().optional()
  })
)
export const pluginRepoRow = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    kind: z.string().optional(),
    displayName: z.string().optional(),
    executionHostId: z.string().nullable().optional(),
    connectionId: z.string().nullable().optional()
  })
)
const repoListAnswer = lazyZodSchema(() => z.object({ repos: z.array(pluginRepoRow) }))
const folderListAnswer = lazyZodSchema(() =>
  z.object({
    folderWorkspaces: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        folderPath: z.string(),
        executionHostId: z.string().nullable().optional(),
        connectionId: z.string().nullable().optional()
      })
    )
  })
)
type ListedWorktree = z.output<typeof worktreeListAnswer>['worktrees'][number]
type ListedFolder = z.output<typeof folderListAnswer>['folderWorkspaces'][number]

export const PLUGIN_WORKSPACE_LABEL_MAX = 512
const LABEL_MAX = PLUGIN_WORKSPACE_LABEL_MAX

/** `refs/heads/main` reads as `main`; a detached or folder workspace has none. */
function branchName(branch: string | undefined): string | null {
  const name = branch?.replace(/^refs\/heads\//, '') ?? ''
  return name || null
}

/** Whether a row's ids and path fit the public bounds; one that does not is left out. */
export function fitsPluginBounds(row: {
  id: string
  path: string
  hostId: string | null
  projectId?: string | null
}): boolean {
  return [row.id, row.path, row.hostId ?? '', row.projectId ?? ''].every(
    (value) => value.length <= PLUGIN_HOST_ID_MAX_LENGTH
  )
}

/** How one host's rows are named: this Orca's own, or a paired server's. */
export type PluginWorkspaceNaming = {
  worktree(worktree: ListedWorktree): {
    id: string
    hostId: string | null
    projectId: string | null
  }
  folder(folder: ListedFolder): { id: string; hostId: string | null }
}

/** The answers of `worktree.list`, `repo.list` and `folderWorkspace.list` from one runtime. */
export type PluginWorkspaceListingAnswers = { listed: unknown; repos: unknown; folders: unknown }

export type PluginWorkspaceListing = {
  /** Git worktrees and folder projects, at most `PLUGIN_WORKSPACE_LIST_LIMIT`. */
  worktreeRows: { row: PluginWorkspaceRow; rawId: string; rawHostId: string | null }[]
  /** Project-group folders, unbounded. */
  projectFolders: PluginWorkspaceRow[]
  /** The runtime held back worktrees beyond `worktreeRows`. */
  worktreesTruncated: boolean
}

/** One runtime's workspace rows; throws a ZodError on a malformed answer. */
export function projectPluginWorkspaceListing(
  answers: PluginWorkspaceListingAnswers,
  naming: PluginWorkspaceNaming
): PluginWorkspaceListing {
  const { worktrees, totalCount, truncated } = worktreeListAnswer.parse(answers.listed)
  const reposById = new Map(repoListAnswer.parse(answers.repos).repos.map((r) => [r.id, r]))
  const folders = folderListAnswer.parse(answers.folders).folderWorkspaces
  const worktreeRows = worktrees.slice(0, PLUGIN_WORKSPACE_LIST_LIMIT).map((worktree) => {
    const repo = reposById.get(worktree.repoId)
    const folder = repo?.kind === 'folder'
    const named = naming.worktree(worktree)
    return {
      rawId: worktree.id,
      rawHostId: worktree.hostId ?? null,
      row: {
        id: named.id,
        kind: folder ? ('folder' as const) : ('worktree' as const),
        name: worktree.displayName.slice(0, LABEL_MAX),
        project: repo?.displayName?.slice(0, LABEL_MAX) || null,
        projectId: named.projectId,
        path: worktree.path,
        branch: folder ? null : (branchName(worktree.branch)?.slice(0, LABEL_MAX) ?? null),
        hostId: named.hostId
      }
    }
  })
  // Project-group folders have no repo row; their key is what selectors take.
  const projectFolders = folders.map((folder) => {
    const named = naming.folder(folder)
    return {
      id: named.id,
      kind: 'folder' as const,
      name: folder.name.slice(0, LABEL_MAX),
      project: null,
      projectId: null,
      path: folder.folderPath,
      branch: null,
      hostId: named.hostId
    }
  })
  return {
    worktreeRows,
    projectFolders,
    worktreesTruncated: truncated === true || (totalCount ?? worktrees.length) > worktreeRows.length
  }
}

/** This Orca's own naming: host ids keep the values host API 1.3 shipped (recorded host, else null). */
export const LOCAL_PLUGIN_WORKSPACE_NAMING: PluginWorkspaceNaming = {
  worktree: (worktree) => ({
    id: pluginWorkspaceId({ id: worktree.id, identityKey: worktree.identity?.key }),
    hostId: worktree.hostId ?? null,
    projectId: worktree.repoId
  }),
  folder: (folder) => ({
    id: folderWorkspaceKey(folder.id),
    hostId: folder.executionHostId ?? null
  })
}
