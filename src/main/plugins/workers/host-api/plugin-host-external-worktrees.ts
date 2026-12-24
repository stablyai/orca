import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { lstatBigInt } from '../../../filesystem/asar-transparent-fs'
import { isLocalWorktreeScanGenerationCurrent } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { findPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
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
  normalizeExternalWorktreeInboxPath,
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
  detect(
    repo: Repo,
    options: { verifyNow: boolean; ambiguousImportKeys?: Set<string> }
  ): Promise<DetectedWorktreeListResult>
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
  entries: { row: DetectedWorktree; id: string }[]
  externalCount: number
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
  requestedId: string | undefined,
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
    const ambiguousImportKeys = new Set<string>()
    const result = await source.detect(original, {
      verifyNow: requestedId !== undefined,
      ambiguousImportKeys
    })
    ctx.scope.signal?.throwIfAborted()
    ctx.scope.assertActive()
    if (
      !result.authoritative ||
      result.source !== 'git' ||
      result.repoId !== original.id ||
      result.repoKind !== 'git'
    ) {
      throw new PluginHostCallError(
        'conflict',
        'could not confirm the current worktrees; refresh the project'
      )
    }
    const external = result.worktrees.filter((row) => eligible(row, original))
    let entries: Catalog['entries']
    if (requestedId === undefined) {
      const candidates = external
        .filter((row) => row.path.length <= PLUGIN_HOST_ID_MAX_LENGTH)
        .slice(0, PLUGIN_WORKSPACE_LIST_LIMIT)
      entries = await mapWithConcurrency(candidates, 8, async (row) => ({
        row,
        id: await checkoutId(row)
      }))
    } else {
      const matches = external.filter((row) => {
        const id = savedId(row)
        return row.id === requestedId || (id !== row.id && requestedId.startsWith(`${id}#`))
      })
      if (matches.length !== 1) {
        throw new PluginHostCallError(
          'conflict',
          'no unique external worktree with this id; refresh the project'
        )
      }
      const [row] = matches
      const key = normalizeExternalWorktreeInboxPath(row.path)
      // Finish catalog-wide checks before the final marker read.
      if (
        ambiguousImportKeys.has(key) ||
        result.worktrees.some(
          (other) => other !== row && normalizeExternalWorktreeInboxPath(other.path) === key
        )
      ) {
        throw new PluginHostCallError('conflict', 'multiple checkouts share this import path')
      }
      entries = [{ row, id: await checkoutId(row) }]
    }
    ctx.scope.signal?.throwIfAborted()
    ctx.scope.assertActive()
    // Keep the decision and write synchronous. External Git operations cannot share this guard.
    const repo = localProject(source, project)
    const current = source.settings()
    const defaults = current.worktreeVisibilityDefaults
    if (
      (result.catalogVersion &&
        !isLocalWorktreeScanGenerationCurrent(repo.id, result.catalogVersion.sequence)) ||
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
    return apply({
      source,
      repo,
      entries,
      externalCount: external.length,
      defaults
    })
  } catch (error) {
    throw pluginRuntimeFailure(error)
  }
}

function savedId(row: DetectedWorktree): string {
  // Older local metadata can carry an instance id without the host stamp.
  const identityKey =
    row.identity?.key ??
    worktreeMetaIdentityKey(row.id, { instanceId: row.instanceId, hostId: 'local' })
  return pluginWorkspaceId({ id: row.id, identityKey })
}

// Saved metadata can outlive a checkout that Git recreates at the same path.
async function checkoutId(row: DetectedWorktree): Promise<string> {
  const id = savedId(row)
  if (id === row.id) {
    return id
  }
  // An unavailable marker can only yield a path ID, never match a previous instance ID.
  const marker = await lstatBigInt(join(row.path, '.git')).catch(() => undefined)
  if (!marker?.ino || !marker.birthtimeNs || (!marker.isFile() && !marker.isDirectory())) {
    return row.id
  }
  const stamp = createHash('sha256')
    .update(`${marker.dev}:${marker.ino}:${marker.birthtimeNs}`)
    .digest('base64url')
  return `${id}#${stamp}`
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
      withCatalog(params, ctx, undefined, ({ repo, entries, externalCount, defaults }) => {
        const worktrees: PluginHostResult<'workspace.listExternalWorktrees'>['worktrees'] = []
        for (const { row, id } of entries) {
          if (id.length > PLUGIN_HOST_ID_MAX_LENGTH) {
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
        return { worktrees, truncated: worktrees.length < externalCount }
      })
  ),
  'workspace.setExternalWorktreeImported': bind(
    PLUGIN_HOST_API['workspace.setExternalWorktreeImported'],
    (params, ctx) =>
      withCatalog(params, ctx, params.worktreeId, ({ source, repo, entries, defaults }) => {
        const [{ row, id }] = entries
        if (id !== params.worktreeId) {
          throw new PluginHostCallError('conflict', 'worktree changed; refresh the project')
        }
        if (findPendingWorktreeRemovalConflict(repo.path, { worktreePath: row.path })) {
          throw new PluginHostCallError('conflict', 'worktree removal is pending')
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
