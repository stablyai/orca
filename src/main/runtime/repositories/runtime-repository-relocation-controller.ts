import { isAbsolute } from 'node:path'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { inspectGitRepoForRegistrationAsync } from '../../git/repositories/discovery/repo-detection'
import { awaitWindowsHostGitEnvironmentReady } from '../../git/command-runner/host-routing/windows-host-git-environment'
import { invalidateAuthorizedRootsCache } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import { rewriteWslMoveOrchestrationHistoryFile } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-orchestration-history-rewrite'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { resolveGitRouteForHost } from '../../providers/execution-host-provider-dispatch'
import { getDaemonHistoryDir } from '../../daemon/launch/daemon-launch-paths'
import { getHistoryRoot, listWslHistoryRoots } from '../../pty/history/terminal-history-paths'
import { findProjectAtSameRealPath } from '../../workspaces/catalog/project-realpath-identity'
import { assertNoProjectWorktreeCreate } from '../../workspaces/creation/worktree-create-in-flight'
import { describeWslUncAccessDenied } from '../../wsl/filesystem/wsl-unc-access-denied'
import {
  renameShellHistories,
  renameTerminalSessions
} from '../../wsl/filesystem/wsl-drive-unc-conversion-stores'
import type { StructuredSessionWorkspaceScope } from '../session-tabs/chat/structured-session-workspace-scope'
import type {
  StopTerminalsForWorktreeArgs,
  StopTerminalsForWorktreeResult
} from '../construction/runtime-host-service-calls'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { runtimePathsEqual } from '../workspaces/catalog/runtime-worktree-path-identity'
import { runtimeRepoIsRegistrationCandidate } from '../workspaces/catalog/runtime-worktree-selection'
import type { RuntimeRepoSelector } from '../workspaces/catalog/runtime-repo-selector'
import {
  assertSameGitRepository,
  collectRelocatedWorktreeIds,
  isSameOrSymlinkRoot,
  repairLinkedWorktrees
} from './repo-relocation-git-checks'
import { stopProjectProcessesForRelocation } from './repo-relocation-process-stop'
import { refuseWindowsDriveProject } from './windows-drive-folder-exemption'

export type RuntimeRepositoryRelocationDependencies = {
  getStore: () => RuntimeStore | null
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  assertAgentSessionStoreWritable: () => Promise<void>
  rekeyMigratedWorkspaceSessions: StructuredSessionWorkspaceScope['rekeyMigratedWorkspaceSessions']
  getOrchestrationDbPath?: () => string
  forgetTerminalTopology: (repoId: string) => void
  stopTerminalsForWorktree?: (
    ...args: StopTerminalsForWorktreeArgs
  ) => StopTerminalsForWorktreeResult
  invalidateResolvedWorktrees: () => void
  invalidateWorktreeScan: (repoId: string) => void
  notifyReposChanged: () => void
  notifyWorktreeFolderRenamed: (
    repoId: string,
    oldWorktreeId: string,
    newWorktreeId: string
  ) => void
}

export class RuntimeRepositoryRelocationController {
  constructor(private readonly deps: RuntimeRepositoryRelocationDependencies) {}

  async relocate(
    repoSelector: RuntimeRepoSelector,
    newPathInput: string,
    options?: { force?: boolean }
  ): Promise<Repo> {
    const store = this.requireStore()
    if (!store.relocateRepoPath) {
      throw new Error('runtime_unavailable')
    }
    const repo = await this.deps.resolveRepo(repoSelector)
    if (isFolderRepo(repo)) {
      throw new Error('Only Git repositories can be relocated with repo.relocate.')
    }
    const executionHostId = getRepoExecutionHostId(repo)
    if (resolveGitRouteForHost(executionHostId).kind !== 'local') {
      throw new Error('Remote repositories must be relocated on their owning Orca host.')
    }
    assertWslMoveRepoWritable(store, repo)
    assertNoProjectWorktreeCreate(repo)

    if (!isAbsolute(newPathInput)) {
      throw new Error('Project path must be an absolute path')
    }
    await refuseWindowsDriveProject(newPathInput, { kind: 'git' })
    await awaitWindowsHostGitEnvironmentReady({ cwd: newPathInput })

    const gitInfo = await inspectGitRepoForRegistrationAsync(newPathInput)
    if (!gitInfo.isRepo) {
      throw new Error(
        gitInfo.ownershipError ??
          (await describeWslUncAccessDenied(newPathInput, store.getSettings())) ??
          `Not a valid git repository: ${newPathInput}`
      )
    }
    if (gitInfo.mainRepoPath !== null) {
      throw new Error(
        `Selected folder is a linked Git worktree, not a main repository checkout: ${newPathInput}`
      )
    }
    if (!(await isSameOrSymlinkRoot(newPathInput, gitInfo.rootPath))) {
      throw new Error(
        `Selected folder is a subdirectory of a Git repository (${gitInfo.rootPath}), not the repository root: ${newPathInput}`
      )
    }

    const newPath = gitInfo.rootPath
    if (runtimePathsEqual(repo.path, newPath)) {
      return repo
    }

    const sameHostRepos = store
      .getRepos()
      .filter(
        (candidate) =>
          candidate.id !== repo.id && runtimeRepoIsRegistrationCandidate(candidate, executionHostId)
      )
    const duplicate =
      sameHostRepos.find(
        (candidate) =>
          runtimePathsEqual(candidate.path, newPathInput) ||
          runtimePathsEqual(candidate.path, newPath)
      ) ?? (await findProjectAtSameRealPath(sameHostRepos, newPath))
    if (duplicate) {
      throw new Error(
        `Another project (${duplicate.displayName}) is already registered at ${newPath}.`
      )
    }

    const persistOptions = await assertSameGitRepository(repo, newPath, options?.force === true)

    await this.deps.assertAgentSessionStoreWritable()
    const initialOldPath = repo.path
    const initialWorktreeIds = collectRelocatedWorktreeIds(store, repo, initialOldPath, newPath)
    if (this.deps.stopTerminalsForWorktree) {
      await stopProjectProcessesForRelocation(
        { stopTerminalsForWorktree: this.deps.stopTerminalsForWorktree },
        repo,
        [...initialWorktreeIds.keys()]
      )
    }

    assertWslMoveRepoWritable(store, repo)
    assertNoProjectWorktreeCreate(repo)

    const oldPath = repo.path
    const worktreeIds = collectRelocatedWorktreeIds(store, repo, oldPath, newPath)
    const relocated = store.relocateRepoPath(repo, newPath, worktreeIds, persistOptions)
    if (!relocated) {
      throw new Error('repo_not_found')
    }

    try {
      const { incomplete } = await this.deps.rekeyMigratedWorkspaceSessions([...worktreeIds])
      if (incomplete) {
        console.warn('[runtime] some chat sessions could not be relocated', repo.id)
      }
    } catch (error) {
      console.warn('[runtime] failed to rekey chat journal during repo relocate', error)
    }

    try {
      renameTerminalSessions(getDaemonHistoryDir(), worktreeIds)
    } catch (error) {
      console.warn('[runtime] failed to rename daemon history during repo relocate', error)
    }

    for (const root of [getHistoryRoot(), ...listWslHistoryRoots()]) {
      try {
        renameShellHistories(root, worktreeIds)
      } catch (error) {
        console.warn('[runtime] failed to rename shell history during repo relocate', error)
      }
    }

    const orchestrationDbPath = this.deps.getOrchestrationDbPath?.()
    if (orchestrationDbPath) {
      try {
        rewriteWslMoveOrchestrationHistoryFile(orchestrationDbPath, {
          inScope: (worktreeId) => worktreeIds.has(worktreeId),
          worktreeId: (worktreeId) => worktreeIds.get(worktreeId) ?? worktreeId
        })
      } catch (error) {
        console.warn('[runtime] failed to update orchestration history during repo relocate', error)
      }
    }

    await repairLinkedWorktrees(store, repo.id, oldPath, newPath)

    invalidateAuthorizedRootsCache()
    this.deps.forgetTerminalTopology(repo.id)
    this.deps.invalidateResolvedWorktrees()
    this.deps.invalidateWorktreeScan(repo.id)
    this.deps.notifyReposChanged()
    for (const [oldWorktreeId, newWorktreeId] of worktreeIds) {
      if (oldWorktreeId !== newWorktreeId) {
        this.deps.notifyWorktreeFolderRenamed(repo.id, oldWorktreeId, newWorktreeId)
      }
    }

    return relocated.repo
  }

  private requireStore(): RuntimeStore {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    return store
  }
}
