import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import {
  InFlightPromiseDedupe,
  stableInFlightKey
} from '../../../shared/concurrency/in-flight-promise-dedupe'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../shared/repository/appearance/repo-badge-color'
import { getNextProjectGroupOrder } from '../../../shared/project/groups/project-groups'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import type {
  NestedRepoScanResult,
  ProjectGroupImportMode,
  ProjectGroupImportResult
} from '../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoDialableSshTargetId,
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { awaitWindowsHostGitEnvironmentReady } from '../../git/command-runner/host-routing/windows-host-git-environment'
import { getRepoName } from '../../git/repositories/repository-name'
import type {
  ExistingCheckoutSuggestion,
  FindExistingCheckoutsArgs
} from '#shared/project/host-setup/existing-checkout-suggestions'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { refuseWslHostWindowsDrivePath } from '../terminal/launch/wsl-host-windows-drive-guard'

type RuntimeNestedRepoImportDependencies = {
  getStore: () => RuntimeStore | null
  invalidateResolvedWorktrees: () => void
  invalidateWorktreeScan: (repoId: string) => void
  notifyReposChanged: () => void
}

type NestedImportArgs = {
  parentPath: string
  groupName: string
  projectPaths: string[]
  mode: ProjectGroupImportMode
}

// A hung import stops holding up its folder after this long.
const IMPORT_HOLD_MS = 10 * 60_000

function sanitizeImportError(fallback: string, error: unknown): string {
  console.warn(`[project-groups] ${fallback}`, error)
  return 'Repository could not be imported'
}

export class RuntimeNestedRepoImport {
  private readonly sameImports = new InFlightPromiseDedupe<ProjectGroupImportResult>(IMPORT_HOLD_MS)
  private readonly folderQueues = new Map<string, Promise<void>>()

  constructor(private readonly deps: RuntimeNestedRepoImportDependencies) {}

  async scan(path: string): Promise<NestedRepoScanResult> {
    if (!isAbsolute(path)) {
      throw new Error('Project path must be an absolute path')
    }
    await refuseWslHostWindowsDrivePath(path)
    await awaitWindowsHostGitEnvironmentReady({ cwd: path })
    const { scanNestedRepos } = await import('../../project-groups/nested-repo-discovery')
    return scanNestedRepos({ path, options: { timeoutMs: 15_000 } })
  }

  async findExistingCheckouts(
    args: FindExistingCheckoutsArgs
  ): Promise<{ suggestions: ExistingCheckoutSuggestion[] }> {
    const workspaceDir = this.deps.getStore()?.getSettings().workspaceDir
    const { findExistingCheckouts } =
      await import('../../workspaces/catalog/existing-checkout-discovery')
    return { suggestions: await findExistingCheckouts({ ...args, workspaceDir }) }
  }

  /** A retry after a lost reply joins the import still running; another import of the folder follows
   *  it, so that it finds the group the first one created. */
  import(args: NestedImportArgs): Promise<ProjectGroupImportResult> {
    const folder = normalizeRuntimePathForComparison(resolve(args.parentPath))
    const key = stableInFlightKey([folder, args.mode, args.groupName, args.projectPaths])
    return this.sameImports.run(key, async () => {
      const { running } = await runKeyedSerializedOperation(this.folderQueues, folder, async () => {
        const running = this.runImport(args)
        await withTimeout<unknown>(running, IMPORT_HOLD_MS, undefined)
        return { running }
      })
      return running
    })
  }

  private async runImport(requested: NestedImportArgs): Promise<ProjectGroupImportResult> {
    await refuseWslHostWindowsDrivePath(requested.parentPath)
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const { admitNestedImport } =
      await import('../../wsl/host-lifecycle/wsl-offline-project-admission')
    const { args, savedThroughWsl } = await admitNestedImport(store, requested)
    await awaitWindowsHostGitEnvironmentReady({ cwd: args.parentPath })
    if (!isAbsolute(args.parentPath)) {
      throw new Error('Project path must be an absolute path')
    }
    const [
      { scanNestedRepos },
      { createNestedProjectGroupResolver, resolveNestedRepoSelection },
      { createNestedRepoImportTargetResolver },
      { inspectGitRepoAccessAsync },
      { detectRepoLocalMetadata }
    ] = await Promise.all([
      import('../../project-groups/nested-repo-discovery'),
      import('../../project-groups/nested-repo-import'),
      import('../../project-groups/nested-repo-import-target'),
      import('../../git/repositories/discovery/repo-detection'),
      import('../../repository-icons/repo-icon-autodetect')
    ])
    const scan = await scanNestedRepos({ path: args.parentPath, options: { timeoutMs: 15_000 } })
    const selection = resolveNestedRepoSelection({ scan, projectPaths: args.projectPaths })
    if (args.mode === 'project') {
      const { importNestedAsMultiRepoProject } =
        await import('../../project-groups/nested-multi-repo-project-import')
      const { result } = await importNestedAsMultiRepoProject({
        store,
        parentPath: scan.selectedPath,
        projectName: args.groupName,
        selectedPaths: selection.selectedPaths,
        rejectedPaths: selection.rejectedPaths,
        savedThroughWsl
      })
      if (result.importedCount + result.alreadyKnownCount > 0) {
        for (const entry of result.projects) {
          if (entry.projectId) {
            this.deps.invalidateWorktreeScan(entry.projectId)
          }
        }
        this.deps.invalidateResolvedWorktrees()
        this.deps.notifyReposChanged()
      }
      return result
    }
    const groupResolver = createNestedProjectGroupResolver({
      parentPath: args.parentPath,
      groupName: args.groupName,
      mode: args.mode,
      connectionId: null,
      repoPaths: selection.selectedPaths,
      existingGroups: store.getProjectGroups(),
      existingRepos: store.getRepos(),
      createGroup: (input) => store.createProjectGroup(input),
      renameGroup: (groupId, name) => store.updateProjectGroup(groupId, { name }),
      reparentGroups: (moves) => store.setProjectGroupParents(moves)
    })
    const results: ProjectGroupImportResult['projects'] = selection.rejectedPaths.map(
      (repoPath) => ({
        path: repoPath,
        status: 'failed',
        errorCode: 'not_in_scan',
        error: 'Repository was not found in the nested repo scan result'
      })
    )
    const importedProjectIdsByRepoPath = new Map<string, string>()
    const importTargetResolver = createNestedRepoImportTargetResolver()
    for (const repoPath of selection.selectedPaths) {
      try {
        await awaitWindowsHostGitEnvironmentReady({ cwd: repoPath })
        const gitAccess = await inspectGitRepoAccessAsync(repoPath)
        if (gitAccess.ownershipError) {
          results.push({ path: repoPath, status: 'failed', error: gitAccess.ownershipError })
          continue
        }
        if (!gitAccess.isRepo) {
          results.push({
            path: repoPath,
            status: 'failed',
            errorCode: 'not_git_repository',
            error: 'Not a valid git repository'
          })
          continue
        }
        const importRepoPath = await importTargetResolver.resolveLocal(repoPath)
        const normalizedImportRepoPath = normalizeRuntimePathForComparison(importRepoPath)
        // Clone and create save Git's resolved path, so a symlinked import root matches it too.
        const resolvedImportRepoPath = await realpath(importRepoPath)
          .then(normalizeRuntimePathForComparison)
          .catch(() => null)
        const alreadyImportedProjectId = importedProjectIdsByRepoPath.get(normalizedImportRepoPath)
        if (alreadyImportedProjectId) {
          results.push({
            path: repoPath,
            projectId: alreadyImportedProjectId,
            status: 'already-known'
          })
          continue
        }
        // Import native rows only; SSH may share the path string. Paired hosts stamp native rows runtime:<env>, which still match.
        const findExisting = (): Repo | undefined =>
          store.getRepos().find(
            (repo) =>
              getRepoDialableSshTargetId(repo) === null &&
              (normalizeRuntimePathForComparison(repo.path) === normalizedImportRepoPath ||
                // The resolved spelling names this machine's folder, so only native rows may match it.
                (resolvedImportRepoPath !== null &&
                  getRepoRoutingConnectionId(repo) === null &&
                  !getRepoExecutionHostId(repo).startsWith('ssh:') &&
                  normalizeRuntimePathForComparison(repo.path) === resolvedImportRepoPath))
          ) ?? savedThroughWsl(importRepoPath)
        const group = groupResolver.getGroupForRepo(repoPath)
        // This host scanned the folder; runtime: is the paired-client address, not another machine.
        const detected = findExisting()
          ? null
          : await detectRepoLocalMetadata({
              repoPath: importRepoPath,
              kind: 'git',
              executionHostId: LOCAL_EXECUTION_HOST_ID
            })
        // Re-read after detection: a concurrent add of the same folder can finish meanwhile.
        const existing = findExisting()
        if (existing) {
          // A rescan can reuse the group, so keep its members' order and append the rest.
          if (group && existing.projectGroupId !== group.id) {
            store.moveProjectToGroup(existing, group.id)
          }
          importedProjectIdsByRepoPath.set(normalizedImportRepoPath, existing.id)
          results.push({ path: repoPath, projectId: existing.id, status: 'already-known' })
          continue
        }
        const repo: Repo = {
          id: randomUUID(),
          path: importRepoPath,
          displayName: getRepoName(importRepoPath),
          badgeColor: DEFAULT_REPO_BADGE_COLOR,
          ...detected,
          addedAt: Date.now(),
          kind: 'git',
          externalWorktreeVisibilityLegacy: false,
          ...(group
            ? {
                projectGroupId: group.id,
                projectGroupOrder: getNextProjectGroupOrder(store.getRepos(), group.id)
              }
            : {})
        }
        store.addRepo(repo)
        importedProjectIdsByRepoPath.set(normalizedImportRepoPath, repo.id)
        results.push({ path: repoPath, projectId: repo.id, status: 'imported' })
      } catch (error) {
        results.push({
          path: repoPath,
          status: 'failed',
          errorCode: 'import_failed',
          error: sanitizeImportError('Failed to import nested repository in runtime', error)
        })
      }
    }
    const importedCount = results.filter((entry) => entry.status === 'imported').length
    const alreadyKnownCount = results.filter((entry) => entry.status === 'already-known').length
    const failedCount = results.filter((entry) => entry.status === 'failed').length
    if (importedCount + alreadyKnownCount === 0) {
      for (const group of groupResolver.getCreatedGroups().toReversed()) {
        store.deleteProjectGroup(group.id)
      }
    } else {
      groupResolver.applyReusedGroupChanges()
    }
    this.deps.invalidateResolvedWorktrees()
    for (const project of results) {
      if (project.projectId) {
        this.deps.invalidateWorktreeScan(project.projectId)
      }
    }
    this.deps.notifyReposChanged()
    const rootGroup = groupResolver.getRootGroup()
    return {
      ...(rootGroup && importedCount + alreadyKnownCount > 0 ? { group: rootGroup } : {}),
      projects: results,
      importedCount,
      alreadyKnownCount,
      failedCount
    }
  }
}
