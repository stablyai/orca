import { isDeepStrictEqual } from 'node:util'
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
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { worktreeMetaIdentityKey } from '../../../../shared/worktree/identity'
import { buildKnownOrcaWorkspaceLayouts } from '../../../../shared/worktree/visibility/ownership'
import type {
  DetectedWorktree,
  DetectedWorktreeListResult
} from '../../../../shared/worktree/types'
import {
  areExternalWorktreeInboxPathsEqual,
  isExplicitlyImportedExternalWorktreePath
} from '../../../../shared/worktree/visibility/external-worktree-inbox'
import { isLegacyRepoForExternalWorktreeVisibility } from '../../../../shared/worktree/visibility/external-worktree-visibility'
import { resolveCustomWorktreeVisibilitySources } from '../../../../shared/worktree/visibility/visibility-sources'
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
  settings(): Pick<
    GlobalSettings,
    'workspaceDir' | 'nestWorkspaces' | 'workspaceDirHistory' | 'worktreeVisibilityDefaults'
  >
  detect(repo: Repo, options: { verifyNow: boolean }): Promise<DetectedWorktreeListResult>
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
  rows: DetectedWorktreeListResult['worktrees']
  defaults: WorktreeVisibilityDefaults | undefined
}

function eligible(row: DetectedWorktree, repo: Repo): boolean {
  return (
    row.repoId === repo.id &&
    !row.selectedCheckout &&
    !row.isBare &&
    !row.removing &&
    !row.removalError &&
    row.ownership !== 'orca-managed' &&
    (!row.hostId || row.hostId === 'local') &&
    (!row.identity || row.identity.executionHostId === 'local')
  )
}

async function withCatalog<T>(
  project: Project,
  ctx: PluginHostMethodContext,
  mode: 'list' | 'write',
  apply: (catalog: Catalog) => T
): Promise<T> {
  const source = ctx.services.externalWorktrees
  if (!source) {
    throw new PluginHostCallError('unavailable', 'external worktrees are unavailable on this host')
  }
  try {
    const original = localProject(source, project)
    const { path, worktreeBasePath } = original
    const before = source.settings()
    const layouts = buildKnownOrcaWorkspaceLayouts(before, original)
    const roots = resolveCustomWorktreeVisibilitySources(
      original,
      before.worktreeVisibilityDefaults
    )
    const result = await source.detect(original, { verifyNow: mode === 'write' })
    ctx.scope.signal?.throwIfAborted()
    ctx.scope.assertActive()
    // Re-read after the scan and keep the decision and write synchronous.
    const repo = localProject(source, project)
    const current = source.settings()
    const defaults = current.worktreeVisibilityDefaults
    if (
      !result.authoritative ||
      result.source !== 'git' ||
      result.repoId !== repo.id ||
      result.repoKind !== 'git' ||
      repo.path !== path ||
      repo.worktreeBasePath !== worktreeBasePath ||
      !isDeepStrictEqual(layouts, buildKnownOrcaWorkspaceLayouts(current, repo)) ||
      !isDeepStrictEqual(roots, resolveCustomWorktreeVisibilitySources(repo, defaults))
    ) {
      throw new PluginHostCallError(
        'conflict',
        'could not confirm the current worktrees; refresh the project'
      )
    }
    return apply({ source, repo, rows: result.worktrees, defaults })
  } catch (error) {
    throw pluginRuntimeFailure(error)
  }
}

function idFor(row: DetectedWorktree): string {
  // Older local metadata can carry an instance id without the host stamp.
  const identityKey =
    row.identity?.key ??
    worktreeMetaIdentityKey(row.id, { instanceId: row.instanceId, hostId: 'local' })
  return pluginWorkspaceId({ id: row.id, identityKey })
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
      withCatalog(params, ctx, 'list', ({ repo, rows, defaults }) => {
        const worktrees: PluginHostResult<'workspace.listExternalWorktrees'>['worktrees'] = []
        const external = rows.filter((row) => eligible(row, repo))
        for (const row of external) {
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
            idScope: id === row.id ? 'path' : 'instance',
            path: row.path,
            name: row.displayName.slice(0, LABEL_MAX),
            branch: pluginWorkspaceBranchName(row.branch),
            ...visibility(repo, row, defaults)
          })
        }
        return { worktrees, truncated: worktrees.length < external.length }
      })
  ),
  'workspace.setExternalWorktreeImported': bind(
    PLUGIN_HOST_API['workspace.setExternalWorktreeImported'],
    (params, ctx) =>
      withCatalog(params, ctx, 'write', ({ source, repo, rows, defaults }) => {
        const matches = rows.filter(
          (row) => eligible(row, repo) && idFor(row) === params.worktreeId
        )
        if (matches.length !== 1) {
          throw new PluginHostCallError(
            'conflict',
            'no unique external worktree with this id; refresh the project'
          )
        }
        const [row] = matches
        // The store compares import paths more broadly than Git, even for rows omitted from the list.
        if (
          rows.some(
            (other) => other !== row && areExternalWorktreeInboxPathsEqual(other.path, row.path)
          )
        ) {
          throw new PluginHostCallError('conflict', 'multiple checkouts share this import path')
        }
        const changed = isExplicitlyImportedExternalWorktreePath(row.path, repo) !== params.imported
        // Confirming an import protects it from an earlier sidebar batch's rollback.
        const saved =
          changed || params.imported ? source.setImported(repo, row.path, params.imported) : repo
        const { imported, visible } = visibility(saved, row, defaults)
        return { changed, imported, visible }
      })
  )
} satisfies Record<string, BoundPluginHostMethod>
