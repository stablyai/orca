import { isRepoOnCatalogHost } from '../../../../shared/execution-host/execution-host'
import { BUILT_IN_WORKTREE_VISIBILITY_SOURCES } from '../../../../shared/worktree/visibility/visibility-sources'
import { requestSidecarWorker } from '../../../sidecar-worker/client'
import type { WorktreeCatalogInput } from './worktree-catalog-worker-protocol'
import { projectCatalogRows } from './worktree-catalog-rows'

type PathMatch = { selected: boolean; imported: boolean; source: number | null }
const sources = BUILT_IN_WORKTREE_VISIBILITY_SOURCES.map((s) => s.relativeRootSegments.join('/'))

// Several replies can land together and run all of their policy projections on one turn.
let pendingRows = 0

function isMatch(value: unknown): value is PathMatch {
  return (
    typeof value === 'object' &&
    value !== null &&
    'selected' in value &&
    typeof value.selected === 'boolean' &&
    'imported' in value &&
    typeof value.imported === 'boolean' &&
    'source' in value &&
    (value.source === null ||
      (typeof value.source === 'number' &&
        Number.isInteger(value.source) &&
        value.source >= 0 &&
        value.source < sources.length))
  )
}

// The final policy pass stays in TypeScript. Keep large listings and unbounded settings off main.
export function trySidecarCatalog(input: WorktreeCatalogInput, signal: AbortSignal) {
  const { repo, settings, gitWorktrees, importedExternalWorktreePaths: imports = [] } = input
  const defaults = settings.worktreeVisibilityDefaults
  const history = settings.workspaceDirHistory ?? []
  if (
    process.platform === 'darwin' ||
    !isRepoOnCatalogHost(repo) ||
    repo.kind === 'folder' ||
    repo.folderUpgradeGitRootPath ||
    repo.wslBridgeOffline ||
    repo.worktreeBasePath ||
    repo.customWorktreeVisibilitySources?.length ||
    repo.worktreeVisibilitySourcePreferences ||
    defaults?.customSources?.length ||
    defaults?.sourcePreferences ||
    repo.path.length > 512 ||
    repo.id.length > 256 ||
    repo.displayName.length > 512 ||
    settings.workspaceDir?.length > 512 ||
    history.length > 4 ||
    history.some((l) => l.path.length > 512) ||
    gitWorktrees.length > 64 ||
    pendingRows + gitWorktrees.length > 256 ||
    imports.length > 128 ||
    gitWorktrees.some((w) => w.path.length > 512 || w.branch.length > 512) ||
    imports.some((path) => path.length > 512)
  ) {
    return
  }
  const live = gitWorktrees.filter((w) => !w.prunable || !!w.removalError).map((w) => ({ ...w }))
  const paths = live.map((w) => w.path)
  const candidates = [repo.path, ...paths, ...imports]
  if (
    candidates.some(
      (path) => !/^(?:\/(?!\/)|[A-Za-z]:[\\/])/u.test(path) || /[^\p{ASCII}]/u.test(path)
    ) ||
    candidates.reduce((total, path) => total + path.length, 0) > 16 * 1024
  ) {
    return
  }
  const snapshot = {
    repo,
    metaFlagsById: input.metaFlagsById,
    settings: {
      ...settings,
      worktreeVisibilityDefaults: { external: defaults?.external },
      workspaceDirHistory: history.map(({ path, nestWorkspaces }) => ({ path, nestWorkspaces }))
    }
  }
  pendingRows += live.length
  return requestSidecarWorker(
    'catalog',
    { repo: repo.path, paths, imports, sources },
    2_000,
    (value): value is PathMatch[] =>
      Array.isArray(value) && value.length === live.length && value.every(isMatch),
    signal
  )
    .then((matches) => {
      if (!matches || signal.aborted) {
        return
      }
      const facts = matches.map(({ selected, imported, source }) => ({
        selected,
        imported,
        visibilitySource:
          source === null
            ? null
            : { kind: 'built-in' as const, id: BUILT_IN_WORKTREE_VISIBILITY_SOURCES[source].id }
      }))
      return projectCatalogRows(snapshot, live, undefined, facts)
    })
    .finally(() => {
      pendingRows -= live.length
    })
}
