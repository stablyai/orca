import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { composeWorktreeId, worktreeIdentityKey } from '../../../shared/worktree/id'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import type { WorkspaceCleanupCandidate } from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  getDefaultWorkspaceCleanupRules,
  resolveWorkspaceCleanupPolicy
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { BotItemsStore } from '../../bots/bot-items-store'
import { Store } from '../../persistence/loading-store/store'
import { createSqliteTestStore } from '../../persistence/persistence-test-harness'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RemoveManagedWorktreeOptions } from '../../runtime/workspaces/catalog/runtime-worktree-selection'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
import { toManualCleanupSummary } from '../../ipc/workspace-cleanup/workspace-cleanup-scan-bot-summary'
import type { WorkspaceCleanupGiteaReviews } from './workspace-cleanup-gitea-review'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-workspace'

export function expiryGit(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    {
      cwd,
      encoding: 'utf8'
    }
  ).trim()
}

/** Real checkout, persisted metadata and Bot Items; only the terminal-free runtime boundary is supplied. */
export function createGiteaExpiryFixture(now: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-gitea-expiry-')))
  const repoPath = join(root, 'repo')
  execFileSync('git', ['init', '-b', 'main', repoPath])
  expiryGit(repoPath, ['config', 'maintenance.auto', 'false'])
  expiryGit(repoPath, ['config', 'gc.auto', '0'])
  writeFileSync(join(repoPath, 'file.txt'), 'base\n')
  expiryGit(repoPath, ['add', '.'])
  expiryGit(repoPath, ['commit', '-m', 'base'])
  const checkout = join(root, 'feature')
  expiryGit(repoPath, ['worktree', 'add', '-b', 'feature', checkout])
  const path = expiryGit(checkout, ['rev-parse', '--show-toplevel'])
  writeFileSync(join(path, 'file.txt'), 'unmerged work\n')
  expiryGit(path, ['commit', '-am', 'feature'])
  const head = expiryGit(path, ['rev-parse', 'HEAD'])
  const repo: Repo = {
    id: 'forge',
    path: repoPath,
    displayName: 'Forge',
    badgeColor: '',
    addedAt: 0
  }
  const worktree: Worktree = {
    id: composeWorktreeId(repo.id, path),
    repoId: repo.id,
    hostId: 'local',
    path,
    head,
    branch: 'refs/heads/feature',
    displayName: 'feature',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGiteaPR: 99,
    isBare: false,
    isMainWorktree: false,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: now - 3 * 60 * 60 * 1000
  }
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'profile', 'data.json') })
  store.addRepo(repo)
  const target = hostWorktreeTarget({ id: worktree.id, hostId: 'local' })
  store.setWorktreeMeta(target, { linkedGiteaPR: 99 })
  const items = BotItemsStore.open(':memory:')
  const url = 'https://codeberg.org/cleanup/example/pulls/99'
  const reviews: WorkspaceCleanupGiteaReviews = new Map([
    [
      worktreeIdentityKey(worktree.id),
      {
        repoId: repo.id,
        repoPath,
        number: 99,
        verifiedAt: now,
        review: {
          provider: 'gitea',
          number: 99,
          title: 'Feature',
          state: 'closed',
          url,
          status: 'success',
          updatedAt: new Date(now).toISOString(),
          mergeable: 'MERGEABLE',
          headSha: head
        }
      }
    ]
  ])
  const candidate: WorkspaceCleanupCandidate = {
    worktreeId: worktree.id,
    repoId: repo.id,
    repoName: repo.displayName,
    connectionId: null,
    executionHostId: 'local',
    displayName: 'feature',
    branch: 'feature',
    path,
    reasons: ['bot-workspace'],
    blockers: [],
    lastActivityAt: worktree.lastActivityAt,
    git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: now },
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null
    },
    fingerprint: 'fixture'
  }
  const workspace: WorkspaceCleanupWorkspace = {
    ref: { ...candidate },
    repo,
    policy: resolveWorkspaceCleanupPolicy(
      { workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() },
      repo
    ),
    input: { ...candidate, botAssociated: true },
    giteaReviews: reviews,
    paneAgentStates: new Map(),
    removing: false,
    identity: worktreeIdentityKey(worktree.id),
    folderSiblings: [],
    localFolderKey: null,
    findPairedHeldFolders: async () => new Set(),
    readPairedFolderChildren: async () => ({ complete: true, children: [] })
  }
  const queue = new WorkspaceLifecycleQueue()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only cleanup's terminal-free host boundary is supplied; removal delegates to real Git.
  const runtime = {
    workspaceLifecycle: queue,
    getExistingOrchestrationDb: () => null,
    listConnectedClientSessions: () => [],
    listTerminals: async () => ({ terminals: [], totalCount: 0, truncated: false }),
    getLocalProvider: () => ({ listProcesses: async () => [] }),
    getWorktreePs: async () => ({
      truncated: false,
      worktrees: [toManualCleanupSummary(repo, { ...worktree, worktreeId: worktree.id }, {})]
    }),
    removeManagedWorktree: async (
      _selector: string,
      options: RemoveManagedWorktreeOptions = {}
    ) => {
      await options.beforePtyStop?.()
      return removeWorktree(repo.path, worktree.path, false)
    }
  } as unknown as OrcaRuntimeService
  return {
    root,
    repo,
    worktree,
    store,
    target,
    items,
    reviews,
    candidate,
    workspace,
    runtime,
    queue,
    url,
    head,
    closeItems: () => items.dispose(),
    removeRoot: () => rmSync(root, { recursive: true, force: true })
  }
}
