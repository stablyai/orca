import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import type { Store } from '../../persistence/loading-store/store'
import { getRepoKind } from '#shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepositoryMetadataOwner } from '../../workspaces/catalog/imported-folder-project-link'
import { relistHiddenProject } from '../../persistence/tracking-repos/relist-hidden-project'
import type { ProjectGroupImportResult } from '../../../shared/project/groups/project-group-types'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../shared/repository/appearance/repo-badge-color'
import { getNextProjectGroupOrder } from '../../../shared/project/groups/project-groups'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { awaitWindowsHostGitEnvironmentReady } from '../../git/command-runner/host-routing/windows-host-git-environment'
import { inspectGitRepoAccessAsync } from '../../git/repositories/discovery/repo-detection'
import { getRepoName } from '../../git/repositories/repository-name'
import {
  createNestedProjectGroupResolver,
  resolveNestedRepoSelection
} from '../../project-groups/nested-repo-import'
import { admitNestedImport } from '../../wsl/host-lifecycle/wsl-offline-project-admission'
import { createNestedRepoImportTargetResolver } from '../../project-groups/nested-repo-import-target'
import { runNestedImportInTurn } from '../../project-groups/nested-import-queue'
import { keepProjectRow } from '../../persistence/tracking-repos/project-add-claims'
import { importNestedAsMultiRepoProject } from '../../project-groups/nested-multi-repo-project-import'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { detectRepoLocalMetadata } from '../../repository-icons/repo-icon-autodetect'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import { invalidateAuthorizedRootsCache } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { emitRepoAdded } from './repo-added-telemetry'
import { notifyReposChanged } from '../../runtime/events/repos-changed-notification'
import { ProjectGroupImportNestedArgs, parseProjectGroupIpcArgs } from './repo-ipc-arg-schemas'
import { getCompletedNestedRepoScan, scanNestedReposForIpc } from './nested-repo-scan-ipc'

function sanitizeNestedRepoImportError(context: string, error: unknown): string {
  console.warn(`[project-groups] ${context}`, error)
  return 'Repository could not be imported'
}

export function registerNestedRepoImportHandler(
  mainWindow: BrowserWindow | null,
  store: Store,
  enqueueMetadata: RepositoryMetadataOwner['enqueueRepositoryMetadata'],
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('projectGroups:importNested', async (_event, rawArgs: unknown) => {
    const requested = parseProjectGroupIpcArgs(
      ProjectGroupImportNestedArgs,
      rawArgs,
      'invalid_project_group_import_nested_args'
    )
    return runNestedImportInTurn<ProjectGroupImportResult>(requested, async () => {
      const admitted = await admitNestedImport(store, requested)
      const { args } = admitted
      const requestedPaths = args.projectPaths
      const completedScan = getCompletedNestedRepoScan(args)
      const scan =
        completedScan ??
        (await scanNestedReposForIpc({
          path: args.parentPath,
          connectionId: args.connectionId,
          options: { timeoutMs: 15_000 }
        }))
      const selection = resolveNestedRepoSelection({ scan, projectPaths: requestedPaths })
      if (args.mode === 'project') {
        const { result, addedRepos } = await importNestedAsMultiRepoProject({
          store,
          parentPath: scan.selectedPath,
          projectName: args.groupName ?? '',
          selectedPaths: selection.selectedPaths,
          rejectedPaths: selection.rejectedPaths,
          connectionId: args.connectionId,
          savedThroughWsl: admitted.savedThroughWsl
        })
        if (addedRepos.length > 0) {
          enqueueMetadata(addedRepos)
          emitRepoAdded('folder_picker', false, true)
        }
        invalidateAuthorizedRootsCache()
        notifyReposChanged(mainWindow)
        return result
      }
      const groupResolver = createNestedProjectGroupResolver({
        parentPath: scan.selectedPath,
        groupName: args.groupName ?? '',
        mode: args.mode,
        connectionId: args.connectionId ?? null,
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

      const acceptedRepos: Repo[] = []
      for (const repoPath of selection.selectedPaths) {
        try {
          // This process cannot validate SSH paths with local Git.
          if (args.connectionId) {
            results.push({
              path: repoPath,
              status: 'failed',
              errorCode: 'not_git_repository',
              error: 'Not a valid git repository'
            })
            continue
          }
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
          const resolvedImportRepoPath = args.connectionId
            ? null
            : await realpath(importRepoPath)
                .then(normalizeRuntimePathForComparison)
                .catch(() => null)
          const alreadyImportedProjectId =
            importedProjectIdsByRepoPath.get(normalizedImportRepoPath)
          if (alreadyImportedProjectId) {
            results.push({
              path: repoPath,
              projectId: alreadyImportedProjectId,
              status: 'already-known'
            })
            continue
          }
          const findExisting = (kind?: 'git'): Repo | undefined =>
            store.getRepos().find(
              (repo) =>
                (!kind || getRepoKind(repo) === kind) &&
                (repo.connectionId ?? null) === (args.connectionId ?? null) &&
                (normalizeRuntimePathForComparison(repo.path) === normalizedImportRepoPath ||
                  // The resolved spelling names this machine's folder, so only local rows may match it.
                  (resolvedImportRepoPath !== null &&
                    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
                    normalizeRuntimePathForComparison(repo.path) === resolvedImportRepoPath))
            ) ?? admitted.savedThroughWsl(importRepoPath, kind)
          const group = groupResolver.getGroupForRepo(repoPath)
          const known = findExisting()
          const detected = known
            ? null
            : await detectRepoLocalMetadata({
                repoPath: importRepoPath,
                kind: 'git',
                executionHostId: LOCAL_EXECUTION_HOST_ID
              })
          // Another add of the same project can finish during detection.
          const found = known ?? findExisting('git')
          const existing = found && keepProjectRow(store, found)
          if (existing) {
            relistHiddenProject(store, existing)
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
            projectHostSetupMethod: 'imported-existing-folder',
            ...(group
              ? {
                  projectGroupId: group.id,
                  projectGroupOrder: getNextProjectGroupOrder(store.getRepos(), group.id)
                }
              : {})
          }
          store.addRepo(repo)
          keepProjectRow(store, repo)
          acceptedRepos.push(repo)
          await prepareLocalWorktreeRootForRepo(store, repo)
          importedProjectIdsByRepoPath.set(normalizedImportRepoPath, repo.id)
          results.push({ path: repoPath, projectId: repo.id, status: 'imported' })
          emitRepoAdded('folder_picker', false, true)
        } catch (error) {
          results.push({
            path: repoPath,
            status: 'failed',
            errorCode: 'import_failed',
            error: sanitizeNestedRepoImportError('Failed to import nested repository', error)
          })
        }
      }

      enqueueMetadata(acceptedRepos)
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
      invalidateAuthorizedRootsCache()
      notifyReposChanged(mainWindow)
      const rootGroup = groupResolver.getRootGroup()
      return {
        ...(rootGroup && importedCount + alreadyKnownCount > 0 ? { group: rootGroup } : {}),
        projects: results,
        importedCount,
        alreadyKnownCount,
        failedCount
      }
    })
  })
}
