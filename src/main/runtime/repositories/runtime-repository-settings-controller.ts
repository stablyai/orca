import type { ProjectRemovalCaller } from '../../persistence/tracking-repos/project-removal-caller'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { isRepoHidden } from '../../../shared/project/catalog/hidden-projects'
import type { Repo } from '../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { SetupAgentStartupPolicy } from '../../../shared/workspace-setup/orca-yaml-hook-types'
import {
  type RuntimeRepoSelector,
  hostQualifiedRepoSelector,
  runtimeRepoSelectorHostId,
  runtimeRepoSelectorText
} from '../workspaces/catalog/runtime-repo-selector'
import { matchTypedOrRealPath } from '../workspaces/catalog/local-checkout-owner'
import {
  pickRepoSelectorMatch,
  type RepoSelectorHiddenPreference
} from '../workspaces/catalog/repo-selector-match'
import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import { invalidateAuthorizedRootsCache } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { teardownStops } from '../workspaces/removal/owned-session-teardown-policy'
import { assertNoProjectWorktreeCreate } from '../../workspaces/creation/worktree-create-in-flight'
import { releaseWorktreeCreatePreparationsForRepo } from '../../workspaces/creation/preparation/worktree-create-preparation-project-removal'
import { beginProjectRemoval } from './removed-project-ledger'

const PROJECT_TERMINAL_STOP_BUDGET_MS = 10_000

type RuntimeRepositorySettingsDependencies = {
  getStore: () => RuntimeStore | null
  selectRepos: (selector: string) => readonly Repo[]
  forgetTerminalTopology: (repoId: string) => void
  /** Optional so test doubles and older wiring keep removing without it. */
  stopProjectTerminals?: (
    repo: Repo,
    options: { deadline: number; closeStructuredSessions: boolean }
  ) => Promise<unknown>
  invalidateResolvedWorktrees: () => void
  invalidateWorktreeScan: (repoId: string) => void
  notifyReposChanged: () => void
  notifyWorktreesChanged: (repoId: string, options: { invalidateGitScans: false }) => void
}

type RepositoryUpdates = Partial<
  Pick<
    Repo,
    | 'displayName'
    | 'badgeColor'
    | 'repoIcon'
    | 'upstream'
    | 'hookSettings'
    | 'editorFormatter'
    | 'worktreeBaseRef'
    | 'worktreeBasePath'
    | 'kind'
    | 'symlinkPaths'
    | 'dictationTerms'
    | 'issueSourcePreference'
    | 'defaultJiraProject'
    | 'externalWorktreeVisibility'
    | 'externalWorktreeVisibilityPromptDismissedAt'
    | 'externalWorktreeInboxBaselinePaths'
    | 'importedExternalWorktreePaths'
    | 'agentWorktreeVisibility'
    | 'customWorktreeVisibilitySources'
    | 'worktreeVisibilitySourcePreferences'
    | 'projectGroupId'
  >
> & {
  projectGroupOrder?: number | null
  sourceControlAi?: Repo['sourceControlAi'] | null
  workspaceCleanupPolicy?: Repo['workspaceCleanupPolicy'] | null
  externalWorktreeDiscoverySuppressedAt?: Repo['externalWorktreeDiscoverySuppressedAt'] | null
  hiddenAt?: Repo['hiddenAt'] | null
  /** Only `null` clears; `omitUndefined` drops a stripped (undefined) field so it never unbinds. */
  ghAccount?: GhAccountBinding | null
  browserProfileId?: string | null
  /** `null` clears the repo's decision so the global default applies. */
  agentWorkspaceTrust?: Repo['agentWorkspaceTrust'] | null
  /** Changes this one hook setting, keeping the rest of the saved row's. */
  setupAgentStartupPolicy?: SetupAgentStartupPolicy
  importedExternalWorktreePathsBase?: string[]
  forgottenWorktreePathsRestore?: string[]
}

// Main computes each row's `visible` from these over cached raw Git scans, so re-list without rescanning.
const WORKTREE_VISIBILITY_INPUTS = [
  'externalWorktreeVisibility',
  'importedExternalWorktreePaths',
  'agentWorktreeVisibility',
  'worktreeBasePath',
  'customWorktreeVisibilitySources',
  'worktreeVisibilitySourcePreferences'
] as const satisfies readonly (keyof RepositoryUpdates)[]

function omitUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined)
  ) as Partial<T>
}

export class RuntimeRepositorySettingsController {
  constructor(private readonly deps: RuntimeRepositorySettingsDependencies) {}

  async show(repoSelector: RuntimeRepoSelector): Promise<Repo> {
    return await this.resolveRepo(repoSelector)
  }

  async setBaseRef(repoSelector: string, baseRef: string): Promise<Repo> {
    const store = this.requireStore()
    const repo = await this.resolveRepo(repoSelector)
    assertWslMoveRepoWritable(store, repo)
    if (isFolderRepo(repo)) {
      throw new Error('Folder mode does not support base refs.')
    }
    const updated = store.updateRepo(repo, { worktreeBaseRef: baseRef })
    if (!updated) {
      throw new Error('repo_not_found')
    }
    this.deps.invalidateResolvedWorktrees()
    this.deps.notifyReposChanged()
    return updated
  }

  /** View-only: hiding stops nothing, so terminals, agents and automations keep running. */
  async setHidden(repoSelector: RuntimeRepoSelector, hidden: boolean): Promise<Repo> {
    const store = this.requireStore()
    // Hide targets the listed copy, unhide the hidden one, when a selector matches both.
    const repo = await this.resolveRepo(repoSelector, hidden ? 'visible' : 'hidden')
    if (isRepoHidden(repo) === hidden) {
      return repo
    }
    assertWslMoveRepoWritable(store, repo)
    const updated = store.updateRepo(repo, { hiddenAt: hidden ? Date.now() : null })
    if (!updated) {
      throw new Error('repo_not_found')
    }
    this.deps.notifyReposChanged()
    return updated
  }

  async update(repoSelector: string, updates: RepositoryUpdates): Promise<Repo> {
    const store = this.requireStore()
    const repo = await this.resolveRepo(repoSelector)
    assertWslMoveRepoWritable(store, repo)
    const { setupAgentStartupPolicy, ...rowUpdates } = updates
    const sanitizedUpdates = omitUndefined(rowUpdates)
    if ('worktreeBasePath' in updates && updates.worktreeBasePath === undefined) {
      sanitizedUpdates.worktreeBasePath = undefined
    }
    if ('worktreeBaseRef' in updates && updates.worktreeBaseRef === undefined) {
      sanitizedUpdates.worktreeBaseRef = undefined
    }
    if (
      'externalWorktreeDiscoverySuppressedAt' in updates &&
      updates.externalWorktreeDiscoverySuppressedAt === null
    ) {
      sanitizedUpdates.externalWorktreeDiscoverySuppressedAt = undefined
    }
    if ('hiddenAt' in updates && updates.hiddenAt === null) {
      sanitizedUpdates.hiddenAt = undefined
    }
    if ('sourceControlAi' in updates && updates.sourceControlAi === null) {
      sanitizedUpdates.sourceControlAi = null
    }
    const buildSetupHookSettings = setupAgentStartupPolicy
      ? (await import('../../../shared/workspace-setup/repo-hook-settings-defaults'))
          .buildSetupAgentStartupHookSettings
      : null
    const write = (proven: Pick<Repo, 'folderUpgradeGitRootPath'>): Repo | null => {
      assertWslMoveRepoWritable(store, repo)
      // Why read here: the caller's copy of the row may predate a script another device just saved.
      const saved = store.getRepoForHost(repo.id, getRepoExecutionHostId(repo)) ?? repo
      const hookSettings =
        setupAgentStartupPolicy && buildSetupHookSettings
          ? {
              hookSettings: buildSetupHookSettings(
                sanitizedUpdates.hookSettings ?? saved.hookSettings,
                setupAgentStartupPolicy
              )
            }
          : {}
      return store.updateRepo(repo, { ...sanitizedUpdates, ...hookSettings, ...proven })
    }
    const updated =
      sanitizedUpdates.kind === 'git' && isFolderRepo(repo)
        ? await (
            await import('../../workspaces/catalog/folder-repo-git-conversion')
          ).commitProvenRepoKindChange(store, repo, write, true)
        : write({})
    if (!updated) {
      throw new Error('repo_not_found')
    }
    if ('worktreeBasePath' in updates) {
      const { prepareLocalWorktreeRootForRepo } =
        await import('../../workspaces/creation/worktree-root-preparation')
      await prepareLocalWorktreeRootForRepo(store, updated)
      invalidateAuthorizedRootsCache()
    }
    this.deps.invalidateResolvedWorktrees()
    if ('worktreeBasePath' in updates) {
      this.deps.invalidateWorktreeScan(repo.id)
    }
    this.deps.notifyReposChanged()
    if (WORKTREE_VISIBILITY_INPUTS.some((key) => key in updates)) {
      this.deps.notifyWorktreesChanged(repo.id, { invalidateGitScans: false })
    }
    return updated
  }

  /** `repo.rm` names a selector; this desktop's own removal names the exact host row. */
  async remove(
    target: string | Repo,
    caller?: ProjectRemovalCaller,
    confirmation?: { isCurrent: () => boolean; retireWorkspaces: () => Promise<void> }
  ): Promise<{ removed: true }> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    // Removal is irreversible: a selector matching several repos never picks one, nor follows a link.
    const repo = typeof target === 'string' ? this.findRegisteredRepo(target, 'none') : target
    const assertRemovable = () => {
      if (confirmation && !confirmation.isCurrent()) {
        throw new Error('repo_not_found')
      }
      assertWslMoveRepoWritable(store, repo)
      assertNoProjectWorktreeCreate(repo)
    }
    assertRemovable()
    // Host owns all shells; clients may stop only loaded workspaces or none. Bound teardown inside repo.rm timeout.
    let deadline = Date.now() + PROJECT_TERMINAL_STOP_BUDGET_MS
    const stopProjectTerminals = async (closeStructuredSessions: boolean): Promise<void> => {
      await this.deps
        .stopProjectTerminals?.(repo, { deadline, closeStructuredSessions })
        .catch((error: unknown) => {
          console.warn('[runtime] failed to stop project terminals on removal', error)
        })
    }
    await stopProjectTerminals(false)
    // The project may have been replaced or a create started while stopping terminals.
    assertRemovable()
    releaseWorktreeCreatePreparationsForRepo(store, repo)
    // A re-add of this project during the teardown below waits for it before taking its chats.
    const removalSettled = beginProjectRemoval(repo)
    try {
      store.removeProjectForHost(repo, caller)
      // Retire confirmed local data before the second PTY wait, without spending its stop budget.
      if (confirmation) {
        const start = Date.now()
        await confirmation.retireWorkspaces()
        deadline += Date.now() - start
      }
      await stopProjectTerminals(teardownStops('project-removal', 'structured-chat'))
    } finally {
      removalSettled()
    }
    this.deps.forgetTerminalTopology(repo.id)
    this.deps.invalidateResolvedWorktrees()
    this.deps.invalidateWorktreeScan(repo.id)
    invalidateAuthorizedRootsCache()
    this.deps.notifyReposChanged()
    return { removed: true }
  }

  reorder(orderedIds: string[]): { status: 'applied' | 'rejected' } {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    if (!store.reorderRepos(orderedIds)) {
      return { status: 'rejected' }
    }
    this.deps.invalidateResolvedWorktrees()
    this.deps.notifyReposChanged()
    return { status: 'applied' }
  }

  private resolveRepo(
    selector: RuntimeRepoSelector,
    prefer?: RepoSelectorHiddenPreference
  ): Promise<Repo> {
    return matchTypedOrRealPath(
      this.deps.getStore(),
      runtimeRepoSelectorText(selector),
      runtimeRepoSelectorHostId(selector),
      async (typed, hostId) =>
        this.findRegisteredRepo(hostQualifiedRepoSelector(typed, hostId), prefer)
    )
  }

  /** Matches stored paths only, never a link to one. */
  private findRegisteredRepo(
    selector: RuntimeRepoSelector,
    prefer?: RepoSelectorHiddenPreference
  ): Repo {
    return pickRepoSelectorMatch(selector, this.deps.selectRepos, prefer)
  }

  private requireStore(): RuntimeStore {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    return store
  }
}
