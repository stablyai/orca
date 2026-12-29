import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { PluginHostResult } from '#shared/plugins/workers/plugin-host-api'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  PLUGIN_WORKSPACE_LIST_LIMIT,
  pluginWorkspaceId
} from '#shared/plugins/workers/plugin-host-api-workspace-methods'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { pluginWslHostIdentityKey } from '#shared/plugins/workers/plugin-wsl-host-identity-key'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { pluginRuntimeWorkspaceId } from './plugin-runtime-workspace-id'

export type PluginWorkspaceRow = PluginHostResult<'workspace.list'>['workspaces'][number]

// The parts of each runtime answer `workspace.list` and `project.list` read; the rest is dropped.
const worktreeListAnswer = lazyZodSchema(() =>
  z.object({
    worktrees: z.array(
      z.object({
        id: z.string(),
        instanceId: z.string().optional(),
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
        executionHostId: z.string().nullable().optional()
      })
    )
  })
)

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

/** The answers of `worktree.list`, `repo.list` and `folderWorkspace.list` from one runtime. */
export type PluginWorkspaceListingAnswers = { listed: unknown; repos: unknown; folders: unknown }

export type PluginWorkspaceListing = {
  /** Git worktrees and folder projects, at most `PLUGIN_WORKSPACE_LIST_LIMIT`. */
  worktreeRows: { rawId: string; row: PluginWorkspaceRow }[]
  /** Project-group folders, unbounded. */
  projectFolders: PluginWorkspaceRow[]
  /** The runtime held back worktrees beyond `worktreeRows`. */
  worktreesTruncated: boolean
}

export type PluginListingHost = { kind: 'wsl' | 'paired'; environmentId: string }

/** Each remote runtime calls itself local. Qualify its ids with the desktop's host. */
export function projectPluginWorkspaceListing(
  answers: PluginWorkspaceListingAnswers,
  host?: PluginListingHost
): PluginWorkspaceListing {
  const hostId = host && toRuntimeExecutionHostId(host.environmentId)
  function listedId(row: { id: string; instanceId?: string; identity?: { key: string } }): string {
    if (host?.kind === 'paired') {
      return pluginRuntimeWorkspaceId(host.environmentId, row.id)
    }
    const identityKey = hostId ? pluginWslHostIdentityKey(hostId, row) : row.identity?.key
    return pluginWorkspaceId({ id: row.id, identityKey })
  }
  const { worktrees, totalCount, truncated } = worktreeListAnswer.parse(answers.listed)
  const reposById = new Map(repoListAnswer.parse(answers.repos).repos.map((r) => [r.id, r]))
  const worktreeRows = worktrees.slice(0, PLUGIN_WORKSPACE_LIST_LIMIT).map((worktree) => {
    const repo = reposById.get(worktree.repoId)
    const folder = repo?.kind === 'folder'
    return {
      rawId: worktree.id,
      row: {
        id: listedId(worktree),
        kind: folder ? ('folder' as const) : ('worktree' as const),
        name: worktree.displayName.slice(0, LABEL_MAX),
        project: repo?.displayName?.slice(0, LABEL_MAX) || null,
        // This Orca's `project.list` does not list a remote host's projects.
        projectId: hostId ? null : worktree.repoId,
        path: worktree.path,
        branch: folder ? null : (branchName(worktree.branch)?.slice(0, LABEL_MAX) ?? null),
        hostId: hostId ?? worktree.hostId ?? null
      }
    }
  })
  // Project-group folders have no repo row; their key is what selectors take.
  const projectFolders = folderListAnswer.parse(answers.folders).folderWorkspaces.map((folder) => ({
    id: listedId({ id: folderWorkspaceKey(folder.id) }),
    kind: 'folder' as const,
    name: folder.name.slice(0, LABEL_MAX),
    project: null,
    projectId: null,
    path: folder.folderPath,
    branch: null,
    hostId: hostId ?? folder.executionHostId ?? null
  }))
  return {
    worktreeRows,
    projectFolders,
    worktreesTruncated: truncated === true || (totalCount ?? worktrees.length) > worktreeRows.length
  }
}
