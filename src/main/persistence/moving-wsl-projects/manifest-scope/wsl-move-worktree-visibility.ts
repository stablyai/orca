/**
 * What a project shows here must still show on the host, which has app-wide defaults of its own:
 * a "show" the project only inherits is written into the row the move carries.
 */
import type { OrcadMigrationDormantStatePayload } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import type { Repo, WorktreeVisibilityDefaults } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { WorktreeOwnership } from '../../../../shared/worktree/types'
import { composeWorktreeId, splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { mergeExternalWorktreeInboxPaths } from '../../../../shared/worktree/visibility/external-worktree-inbox'
import {
  effectiveExternalWorktreeVisibility,
  isLegacyRepoForExternalWorktreeVisibility
} from '../../../../shared/worktree/visibility/external-worktree-visibility'
import {
  areRuntimePathsEqual,
  buildKnownOrcaWorkspaceLayouts,
  classifyWorktreeOwnership
} from '../../../../shared/worktree/visibility/ownership'
import { buildWorktreeSourcePreferenceUpdate } from '../../../../shared/worktree/visibility/visibility-source-preferences'
import {
  BUILT_IN_WORKTREE_VISIBILITY_SOURCES,
  createWorktreeVisibilitySourceMatcher,
  effectiveBuiltInWorktreeSourceVisibility,
  resolveCustomWorktreeVisibilitySources
} from '../../../../shared/worktree/visibility/visibility-sources'
import { shouldShowWorktree } from '../../../../shared/worktree/visibility/worktree-visibility-resolution'
import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/paths/configured-worktree-base-path'
import { getPersistedWorktreeOwnerId } from '../../restoring-sessions/session-worktree-ownership'
import type { WslMoveStayingFolder } from './wsl-move-drive-workspaces'

type VisibilitySettings = Pick<
  GlobalSettings,
  'workspaceDir' | 'nestWorkspaces' | 'workspaceDirHistory' | 'worktreeVisibilityDefaults'
>

const HOST_DEFAULTS: WorktreeVisibilityDefaults = { external: 'hide' }

export function withWslMoveWorktreeVisibility(
  repos: readonly Repo[],
  settings: VisibilitySettings,
  state: Pick<OrcadMigrationDormantStatePayload, 'worktreeMeta' | 'workspaceSession'>,
  stayingFolders: readonly WslMoveStayingFolder[] = []
): Repo[] {
  const openPaths = openWorktreePathsByRepo(state.workspaceSession)
  return repos.map((repo) => {
    if (repo.kind === 'folder') {
      return repo
    }
    const carried = withInheritedShow(repo, settings.worktreeVisibilityDefaults)
    const hostWouldHide = hiddenByMoveRule(repo, settings, state.worktreeMeta)
    const imported = [
      ...(openPaths.get(repo.id) ?? []).filter((path) => hostWouldHide(path, carried)),
      ...stayingFolders
        .filter((row) => row.repoId === repo.id && hostWouldHide(row.folder, carried, true))
        .map((row) => row.linuxPath)
    ]
    return imported.length > 0
      ? {
          ...carried,
          importedExternalWorktreePaths: mergeExternalWorktreeInboxPaths(
            repo.importedExternalWorktreePaths,
            imported
          )
        }
      : carried
  })
}

function withInheritedShow(repo: Repo, defaults: WorktreeVisibilityDefaults | undefined): Repo {
  const legacy = isLegacyRepoForExternalWorktreeVisibility(repo)
  let carried = repo
  if (
    !repo.externalWorktreeVisibility &&
    effectiveExternalWorktreeVisibility(repo, legacy, defaults) === 'show'
  ) {
    // An own choice alone would re-derive an old project's legacy mark.
    carried = {
      ...carried,
      externalWorktreeVisibility: 'show',
      externalWorktreeVisibilityLegacy: legacy
    }
  }
  for (const { id } of BUILT_IN_WORKTREE_VISIBILITY_SOURCES) {
    if (
      effectiveBuiltInWorktreeSourceVisibility(repo, id, defaults) === 'show' &&
      effectiveBuiltInWorktreeSourceVisibility(repo, id) !== 'show'
    ) {
      carried = {
        ...carried,
        worktreeVisibilitySourcePreferences: buildWorktreeSourcePreferenceUpdate(
          carried,
          { kind: 'built-in', id },
          'show'
        )
      }
    }
  }
  return carried
}

/** Whether a worktree is listed here and the carried row alone would not list it on the host. */
function hiddenByMoveRule(
  repo: Repo,
  settings: VisibilitySettings,
  worktreeMeta: OrcadMigrationDormantStatePayload['worktreeMeta']
): (path: string, carried: Repo, stays?: boolean) => boolean {
  const metaById = new Map(worktreeMeta.map((row) => [row.worktreeId, row.meta]))
  const knownOrcaLayouts = buildKnownOrcaWorkspaceLayouts(settings, repo)
  const matcherOf = (defaults?: WorktreeVisibilityDefaults) =>
    createWorktreeVisibilitySourceMatcher(
      [repo.path],
      resolveCustomWorktreeVisibilitySources(repo, defaults),
      resolveConfiguredWorktreeBasePaths(repo)
    )
  const sourceHere = matcherOf(settings.worktreeVisibilityDefaults)
  const sourceOnHost = matcherOf()
  const isLegacyRepoForVisibility = isLegacyRepoForExternalWorktreeVisibility(repo)
  return (path, carried, stays = false) => {
    const isSelectedCheckout = areRuntimePathsEqual(path, repo.path)
    const ownershipWith = (meta: WorktreeMeta | undefined): WorktreeOwnership =>
      classifyWorktreeOwnership({
        repo,
        worktree: { path, isMainWorktree: isSelectedCheckout },
        meta,
        settings,
        knownOrcaLayouts,
        visibilitySource: sourceHere(path)
      })
    const ownership = ownershipWith(metaById.get(composeWorktreeId(repo.id, path)))
    // The saved details of a workspace that stays never reach the host.
    const ownershipOnHost = stays ? ownershipWith(undefined) : ownership
    const shared = { worktree: { path }, isLegacyRepoForVisibility, isSelectedCheckout }
    return (
      shouldShowWorktree({
        ...shared,
        ownership,
        repo,
        visibilityDefaults: settings.worktreeVisibilityDefaults,
        importedExternalWorktreePaths: repo.importedExternalWorktreePaths,
        visibilitySource: sourceHere(path)
      }) &&
      !shouldShowWorktree({
        ...shared,
        // The host's workspace folders differ, so a folder only this computer knows is external there.
        ownership: ownershipOnHost === 'unknown-legacy' ? 'external' : ownershipOnHost,
        repo: carried,
        visibilityDefaults: HOST_DEFAULTS,
        importedExternalWorktreePaths: carried.importedExternalWorktreePaths,
        visibilitySource: sourceOnHost(path)
      })
    )
  }
}

function openWorktreePathsByRepo(
  session: OrcadMigrationDormantStatePayload['workspaceSession']
): Map<string, string[]> {
  const byRepo = new Map<string, string[]>()
  const rows = [
    session?.tabsByWorktree,
    session?.unifiedTabs,
    session?.openFilesByWorktree,
    session?.browserTabsByWorktree
  ].flatMap((record) => Object.entries<readonly unknown[]>(record ?? {}))
  const open = new Set(rows.filter(([, tabs]) => tabs.length > 0).map(([key]) => key))
  for (const key of [...open].sort()) {
    const worktreeId = getPersistedWorktreeOwnerId(key)
    const parsed = worktreeId ? splitWorktreeIdForFilesystem(worktreeId) : null
    if (parsed) {
      byRepo.set(parsed.repoId, [...(byRepo.get(parsed.repoId) ?? []), parsed.worktreePath])
    }
  }
  return byRepo
}
