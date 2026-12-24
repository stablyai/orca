import { isRepoOnCatalogHost } from '../../../../shared/execution-host/execution-host'
import {
  PLUGIN_HOST_API,
  type PluginHostParams,
  type PluginHostResult
} from '../../../../shared/plugins/workers/plugin-host-api'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  PLUGIN_WORKSPACE_LABEL_MAX_LENGTH as LABEL_MAX,
  PLUGIN_WORKSPACE_LIST_LIMIT,
  pluginWorkspaceBranchName,
  pluginWorkspaceId
} from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo, WorktreeVisibilityDefaults } from '../../../../shared/repository/repo-types'
import type {
  DetectedWorktree,
  DetectedWorktreeListResult
} from '../../../../shared/worktree/types'
import { isExplicitlyImportedExternalWorktreePath } from '../../../../shared/worktree/visibility/external-worktree-inbox'
import { isLegacyRepoForExternalWorktreeVisibility } from '../../../../shared/worktree/visibility/external-worktree-visibility'
import { shouldShowWorktree } from '../../../../shared/worktree/visibility/worktree-visibility-resolution'
import { PluginHostCallError } from './plugin-host-call-scope'
import { pluginRuntimeFailure } from './plugin-host-runtime-call'
import {
  bind,
  type BoundPluginHostMethod,
  type PluginHostMethodContext
} from './plugin-host-method-bind'

export type PluginExternalWorktrees = {
  repos(): readonly Repo[]
  defaults(): WorktreeVisibilityDefaults | undefined
  detect(repo: Repo): Promise<DetectedWorktreeListResult>
  setImported(repo: Repo, path: string, imported: boolean): Repo
}

type Project = PluginHostParams<'workspace.listExternalWorktrees'>

function localProject(source: PluginExternalWorktrees, { projectId, hostId }: Project): Repo {
  const matches = source
    .repos()
    .filter((repo) => repo.id === projectId && (!hostId || isRepoOnCatalogHost(repo)))
  const [repo] = matches
  if (matches.length > 1) {
    throw new PluginHostCallError(
      'action_failed',
      'two hosts have this project; pass hostId "local"'
    )
  }
  if (!repo || isFolderRepo(repo) || !isRepoOnCatalogHost(repo)) {
    throw new PluginHostCallError('action_failed', 'select a local Git project')
  }
  return repo
}

type Catalog = {
  source: PluginExternalWorktrees
  repo: Repo
  rows: DetectedWorktree[]
  defaults: WorktreeVisibilityDefaults | undefined
}

async function withCatalog<T>(
  project: Project,
  ctx: PluginHostMethodContext,
  apply: (catalog: Catalog) => T
): Promise<T> {
  const source = ctx.services.externalWorktrees
  if (!source) {
    throw new PluginHostCallError('unavailable', 'external worktrees are unavailable on this host')
  }
  try {
    const original = localProject(source, project)
    const path = original.path
    const result = await source.detect(original)
    ctx.scope.signal?.throwIfAborted()
    ctx.scope.assertActive()
    // Re-read after the scan and keep the decision and write synchronous.
    const repo = localProject(source, project)
    if (
      !result.authoritative ||
      result.repoId !== repo.id ||
      result.repoKind !== 'git' ||
      repo.path !== path
    ) {
      throw new PluginHostCallError(
        'conflict',
        'could not confirm the current worktrees; refresh the project'
      )
    }
    const rows = result.worktrees.filter(
      (row) =>
        row.repoId === repo.id &&
        !row.selectedCheckout &&
        !row.isBare &&
        !row.removing &&
        row.ownership !== 'orca-managed' &&
        (!row.hostId || row.hostId === 'local') &&
        (!row.identity || row.identity.executionHostId === 'local')
    )
    return apply({ source, repo, rows, defaults: source.defaults() })
  } catch (error) {
    throw pluginRuntimeFailure(error)
  }
}

function idFor(row: DetectedWorktree): string {
  return pluginWorkspaceId({ id: row.id, identityKey: row.identity?.key })
}

function visibility(
  repo: Repo,
  row: DetectedWorktree,
  defaults: WorktreeVisibilityDefaults | undefined
) {
  const imported = isExplicitlyImportedExternalWorktreePath(row.path, repo)
  const visibleWithoutImport = shouldShowWorktree({
    worktree: row,
    ownership: row.ownership,
    repo,
    isLegacyRepoForVisibility: isLegacyRepoForExternalWorktreeVisibility(repo),
    isSelectedCheckout: row.selectedCheckout,
    visibilityDefaults: defaults,
    visibilitySource: row.visibilitySource
  })
  return { imported, visibleWithoutImport, visible: imported || visibleWithoutImport }
}

export const PLUGIN_EXTERNAL_WORKTREE_HANDLERS = {
  'workspace.listExternalWorktrees': bind(
    PLUGIN_HOST_API['workspace.listExternalWorktrees'],
    (params, ctx) =>
      withCatalog(params, ctx, ({ repo, rows, defaults }) => {
        const worktrees: PluginHostResult<'workspace.listExternalWorktrees'>['worktrees'] = []
        for (const row of rows) {
          if (worktrees.length === PLUGIN_WORKSPACE_LIST_LIMIT) {
            break
          }
          const id = idFor(row)
          if (
            id.length > PLUGIN_HOST_ID_MAX_LENGTH ||
            row.path.length > PLUGIN_HOST_ID_MAX_LENGTH
          ) {
            continue
          }
          worktrees.push({
            id,
            path: row.path,
            name: row.displayName.slice(0, LABEL_MAX),
            branch: pluginWorkspaceBranchName(row.branch),
            ...visibility(repo, row, defaults)
          })
        }
        return { worktrees, truncated: worktrees.length < rows.length }
      })
  ),
  'workspace.setExternalWorktreeImported': bind(
    PLUGIN_HOST_API['workspace.setExternalWorktreeImported'],
    (params, ctx) =>
      withCatalog(params, ctx, ({ source, repo, rows, defaults }) => {
        const matches = rows.filter((row) => idFor(row) === params.worktreeId)
        if (matches.length !== 1) {
          throw new PluginHostCallError(
            'conflict',
            'no unique external worktree with this id; refresh the project'
          )
        }
        const [row] = matches
        const changed = isExplicitlyImportedExternalWorktreePath(row.path, repo) !== params.imported
        const saved = changed ? source.setImported(repo, row.path, params.imported) : repo
        const { imported, visible } = visibility(saved, row, defaults)
        return { changed, imported, visible }
      })
  )
} satisfies Record<string, BoundPluginHostMethod>
