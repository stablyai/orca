import { repairLinkedWorktrees } from './repo-relocation-worktrees'
import { isAbsolute } from 'node:path'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { inspectGitCheckoutForRelocation } from '../../git/repositories/discovery/repo-detection'
import { awaitWindowsHostGitEnvironmentReady } from '../../git/command-runner/host-routing/windows-host-git-environment'
import { invalidateAuthorizedRootsCache } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { resolveGitRouteForHost } from '../../providers/execution-host-provider-dispatch'
import { relocateRepoHistories, worktreeMoveBatches } from './repo-relocation-history'
import { findProjectAtSameRealPath } from '../../workspaces/catalog/project-realpath-identity'
import { assertNoProjectWorktreeCreate } from '../../workspaces/creation/worktree-create-in-flight'
import { describeWslUncAccessDenied } from '../../wsl/filesystem/wsl-unc-access-denied'
import type { StructuredSessionWorkspaceScope } from '../session-tabs/chat/structured-session-workspace-scope'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { runtimePathsEqual } from '../workspaces/catalog/runtime-worktree-path-identity'
import { runtimeRepoIsRegistrationCandidate } from '../workspaces/catalog/runtime-worktree-selection'
import type { RuntimeRepoSelector } from '../workspaces/catalog/runtime-repo-selector'
import {
  assertSameGitRepository,
  collectRelocatedWorktreeIds,
  isSameOrSymlinkRoot
} from './repo-relocation-git-checks'
import {
  withProjectProcessesStopped,
  type RepoRelocationProcessStopDeps
} from './repo-relocation-process-stop'
import { refuseWindowsDriveProject } from './windows-drive-folder-exemption'

export type RuntimeRepositoryRelocationDependencies = RepoRelocationProcessStopDeps & {
  getStore: () => RuntimeStore | null
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  assertAgentSessionStoreWritable: () => Promise<void>
  rekeyMigratedWorkspaceSessions: StructuredSessionWorkspaceScope['rekeyMigratedWorkspaceSessions']
  getOrchestrationDbPath?: () => string
  forgetTerminalTopology: (repoId: string) => void
  invalidateResolvedWorktrees: () => void
  invalidateWorktreeScan: (repoId: string) => void
  notifyReposChanged: () => void
  notifyWorktreeFolderRenamed: (
    repoId: string,
    oldWorktreeId: string,
    newWorktreeId: string
  ) => void
}

const relocating = new WeakMap<RuntimeStore, Map<string, string>>()

class IncompleteRepoRelocation extends Error {
  readonly code = 'repo_relocation_incomplete'
  readonly data: { repoId: string; path: string; pending: string[] }

  constructor(repo: Repo, progress: { chats: boolean; histories: boolean }, detail = '') {
    const pending = (['chats', 'histories'] as const).filter((phase) => progress[phase])
    super(
      `Project path updated to ${repo.path}, but migration of ${pending.join(' and ')} is incomplete.${detail} Retry repo set --repo id:${repo.id} --path with the same destination.`
    )
    this.data = { repoId: repo.id, path: repo.path, pending }
  }
}

export class RuntimeRepositoryRelocationController {
  constructor(private readonly deps: RuntimeRepositoryRelocationDependencies) {}

  async relocate(
    repoSelector: RuntimeRepoSelector,
    newPathInput: string,
    options?: { force?: boolean }
  ): Promise<Repo> {
    const store = this.requireStore()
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

    const gitInfo = await inspectGitCheckoutForRelocation(newPathInput)
    if (!gitInfo.isRepo) {
      throw new Error(
        gitInfo.ownershipError ??
          (await describeWslUncAccessDenied(newPathInput, store.getSettings())) ??
          `Not a valid git repository: ${newPathInput}`
      )
    }
    if (!(await isSameOrSymlinkRoot(gitInfo.gitDir, gitInfo.commonDir))) {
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
    const active = relocating.get(store) ?? new Map<string, string>()
    if (
      active.has(repo.id) ||
      [...active.values()].some((destination) => runtimePathsEqual(destination, newPath))
    ) {
      throw new Error('Repository or destination already involved in a relocation.')
    }
    relocating.set(store, active)
    active.set(repo.id, newPath)
    try {
      return await this.relocateValidated(
        store,
        repo,
        newPath,
        newPathInput,
        gitInfo.commonDir,
        options?.force === true
      )
    } finally {
      active.delete(repo.id)
    }
  }

  private async relocateValidated(
    store: RuntimeStore,
    repo: Repo,
    newPath: string,
    newPathInput: string,
    commonDir: string,
    force: boolean
  ): Promise<Repo> {
    if (
      !store.relocateRepoPath ||
      !store.getPendingRepoRelocation ||
      !store.saveRepoRelocationProgress
    ) {
      throw new Error('runtime_unavailable')
    }
    const executionHostId = getRepoExecutionHostId(repo)
    const pending = store.getPendingRepoRelocation(repo)
    if (runtimePathsEqual(repo.path, newPath)) {
      if (pending) {
        await this.finishRelocation(store, repo, true)
      }
      return repo
    }
    if (pending) {
      throw new IncompleteRepoRelocation(repo, pending)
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

    const persistOptions = await assertSameGitRepository(repo, newPath, force)

    await this.deps.assertAgentSessionStoreWritable()
    const oldPath = repo.path
    const { moved, physicalRoot } = await repairLinkedWorktrees(oldPath, newPath, commonDir)
    const initialWorktreeIds = collectRelocatedWorktreeIds(store, repo, oldPath, newPath, moved)
    const relocateRepoPath = store.relocateRepoPath.bind(store)
    const { relocated, worktreeIds } = await withProjectProcessesStopped(
      this.deps,
      repo,
      [...initialWorktreeIds.keys()],
      () => {
        assertWslMoveRepoWritable(store, repo)
        assertNoProjectWorktreeCreate(repo)

        const worktreeIds = collectRelocatedWorktreeIds(store, repo, oldPath, newPath, moved)
        for (const id of worktreeIds.keys()) {
          if (!initialWorktreeIds.has(id)) {
            throw new Error('Worktrees changed during relocation. Retry to stop the new worktrees.')
          }
        }
        const validated = new Map(sameHostRepos.map((row) => [row.id, row.path]))
        // A newly registered symlink would not have participated in the realpath check.
        if (
          store
            .getRepos()
            .some(
              (candidate) =>
                candidate.id !== repo.id &&
                runtimeRepoIsRegistrationCandidate(candidate, executionHostId) &&
                validated.get(candidate.id) !== candidate.path
            )
        ) {
          throw new Error('Registered projects changed during relocation. Retry the command.')
        }
        const ordered = new Map(worktreeMoveBatches([...worktreeIds]).flat())
        const relocated = relocateRepoPath(repo, newPath, ordered, {
          ...persistOptions,
          physicalRoot
        })
        return { relocated, worktreeIds: ordered }
      }
    )
    try {
      await this.finishRelocation(store, relocated.repo)
    } finally {
      this.refresh(repo.id, worktreeIds)
    }
    return relocated.repo
  }

  private async finishRelocation(store: RuntimeStore, repo: Repo, retry = false): Promise<void> {
    const pending = store.getPendingRepoRelocation?.(repo)
    if (!pending || !store.saveRepoRelocationProgress) {
      throw new Error('Missing repository relocation recovery record')
    }
    await store.flushPendingOrThrowAsync?.()
    const progress = { ...pending }
    const save = store.saveRepoRelocationProgress.bind(store)
    const checkpoint = async (): Promise<void> => {
      save(repo, { ...progress })
      await store.flushPendingOrThrowAsync?.()
    }
    let detail = ''
    for (const phase of ['chats', 'histories'] as const) {
      if (!progress[phase]) {
        continue
      }
      const remaining = phase === 'chats' ? 'remainingChatPairs' : 'remainingHistoryPairs'
      try {
        if (phase === 'chats' && retry) {
          await this.deps.assertAgentSessionStoreWritable()
        }
        const batches = worktreeMoveBatches(progress[remaining] ?? progress.pairs)
        for (const [index, batch] of batches.entries()) {
          if (phase === 'chats') {
            if ((await this.deps.rekeyMigratedWorkspaceSessions(batch)).incomplete) {
              break
            }
          } else {
            await relocateRepoHistories(new Map(batch), this.deps.getOrchestrationDbPath?.())
          }
          if (index + 1 === batches.length) {
            progress[phase] = false
            delete progress[remaining]
          } else {
            // Persist B → C before A → B so a replay cannot move A's data to C.
            progress[remaining] = batches.slice(index + 1).flat()
            await checkpoint()
          }
        }
      } catch (error) {
        if (
          phase === 'histories' &&
          error instanceof Error &&
          error.message.startsWith('Shell history collision')
        ) {
          detail = ` ${error.message}`
        }
        console.warn(`[runtime] failed to move repository ${phase}`, error)
      }
    }
    await checkpoint()
    if (progress.chats || progress.histories) {
      throw new IncompleteRepoRelocation(repo, progress, detail)
    }
  }

  private refresh(repoId: string, worktreeIds: ReadonlyMap<string, string>): void {
    invalidateAuthorizedRootsCache()
    this.deps.forgetTerminalTopology(repoId)
    this.deps.invalidateResolvedWorktrees()
    this.deps.invalidateWorktreeScan(repoId)
    this.deps.notifyReposChanged()
    for (const [oldWorktreeId, newWorktreeId] of worktreeIds) {
      if (oldWorktreeId !== newWorktreeId) {
        this.deps.notifyWorktreeFolderRenamed(repoId, oldWorktreeId, newWorktreeId)
      }
    }
  }

  private requireStore(): RuntimeStore {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    return store
  }
}
