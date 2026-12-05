import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type {
  GitStatusEntry,
  GitStatusResult
} from '../../../../../../shared/git/status/git-status-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  LOCKED_WORKTREE_REMOVAL_PREFIX,
  RUNNING_AGENT_SESSION_REMOVAL_PREFIX,
  WORKTREE_TEARDOWN_FORCE_HINT
} from '../../../../../../shared/worktree/removal/removal'
import type { WorktreeAtRiskLocalFiles } from '../../../../../../shared/worktree/removal/at-risk-local-files'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeDeleteState } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import DeleteWorktreeDialog from './DeleteWorktreeDialog'
import { toWorktreeDeleteIdentities } from './worktree-delete-request'

const appRepo: Repo = {
  id: 'app',
  path: '/Users/alex/projects/app',
  displayName: 'app',
  badgeColor: '',
  addedAt: 1
}

function makeFixtureWorktree(
  idSuffix: string,
  displayName: string,
  path: string,
  extra: Partial<Worktree> = {}
): Worktree {
  return {
    id: `${extra.repoId ?? appRepo.id}::${path}`,
    instanceId: `inst-${idSuffix}`,
    repoId: extra.repoId ?? appRepo.id,
    path,
    displayName,
    head: 'abc123',
    branch: idSuffix,
    isBare: false,
    isMainWorktree: false,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...extra
  }
}

const parentWorktree = makeFixtureWorktree(
  'feature-sidebar-nav',
  'feature-sidebar-nav',
  '/Users/alex/projects/app/feature-sidebar-nav'
)

const childOne = makeFixtureWorktree(
  'fix-terminal-scroll-sync',
  'fix-terminal-scroll-sync',
  '/Users/alex/projects/app/fix-terminal-scroll-sync'
)

const childTwo = makeFixtureWorktree(
  'refactor-tab-drag-state',
  'refactor-tab-drag-state',
  '/Users/alex/projects/app/refactor-tab-drag-state'
)

const grandchildOne = makeFixtureWorktree(
  'fix-scroll-anchor-jitter',
  'fix-scroll-anchor-jitter',
  '/Users/alex/projects/app/fix-scroll-anchor-jitter'
)

const longParent = makeFixtureWorktree(
  'feat-workspace-navigation-redesign-phase-two',
  'feat-workspace-navigation-redesign-phase-two',
  '/Users/alex/projects/acme-monorepo/worktrees/feat-workspace-navigation-redesign-phase-two'
)

const longChildOne = makeFixtureWorktree(
  'fix-workspace-session-hydration-race-condition',
  'fix-workspace-session-hydration-race-condition',
  '/Users/alex/projects/acme-monorepo/worktrees/fix-workspace-session-hydration-race-condition'
)

const longChildTwo = makeFixtureWorktree(
  'feat-remote-host-ssh-tunnel-reconnect-backoff',
  'feat-remote-host-ssh-tunnel-reconnect-backoff',
  '/Users/alex/projects/acme-monorepo/worktrees/feat-remote-host-ssh-tunnel-reconnect-backoff'
)

const dirtyEntries: GitStatusEntry[] = [
  { path: 'src/terminal/scroll-sync.ts', status: 'modified', area: 'unstaged' },
  { path: 'src/terminal/viewport-store.ts', status: 'modified', area: 'unstaged' },
  { path: 'src/terminal/scroll-debug.ts', status: 'untracked', area: 'untracked' }
]

const parentLocalFiles = ['.cache-local/', '.tmp/', '.env.local', 'coverage/', 'dist/', '.turbo/']
const childLocalFiles = ['.cache-local/', '.tmp/']

function lineageFixture(
  options: {
    parent?: Worktree
    children?: Worktree[]
    lineageParentByChildId?: Record<string, Worktree>
    repos?: Repo[]
    /** Omit a worktree from gitStatusByWorktree to exercise live hydration via window.api.git.status. */
    uncachedWorktreeIds?: string[]
    dirtyByWorktreeId?: Record<string, GitStatusEntry[]>
    statusByPath?: Record<string, GitStatusResult>
    pendingStatusPaths?: string[]
    localFilesByPath?: Record<string, string[]>
    pendingLocalFilePaths?: string[]
    unsupportedLocalFilePaths?: string[]
    deleteState?: WorktreeDeleteState
    width?: number
    heightClassName?: string
  } = {},
  interact?: (frame: HTMLElement) => void
) {
  const parent = options.parent ?? parentWorktree
  const children = options.children ?? [childOne, childTwo]
  const all = [parent, ...children]
  const repos = options.repos ?? [appRepo]
  const uncached = new Set(options.uncachedWorktreeIds ?? [])
  const pendingStatus = new Set(options.pendingStatusPaths ?? [])
  const pendingLocal = new Set(options.pendingLocalFilePaths ?? [])
  const unsupportedLocal = new Set(options.unsupportedLocalFilePaths ?? [])
  const identities = toWorktreeDeleteIdentities(all)
  const lineageEntries = Object.fromEntries(
    children.map((child) => {
      const linkParent = options.lineageParentByChildId?.[child.id] ?? parent
      return [
        child.id,
        {
          worktreeId: child.id,
          worktreeInstanceId: child.instanceId ?? child.id,
          parentWorktreeId: linkParent.id,
          parentWorktreeInstanceId: linkParent.instanceId ?? linkParent.id,
          origin: 'manual' as const,
          capture: { source: 'manual-action' as const, confidence: 'explicit' as const },
          createdAt: 1
        }
      ]
    })
  )
  const worktreesByRepo: Record<string, Worktree[]> = {}
  for (const w of all) {
    ;(worktreesByRepo[w.repoId] ??= []).push(w)
  }
  const gitStatusByWorktree = Object.fromEntries(
    all
      .filter((w) => !uncached.has(w.id) && !w.hostId)
      .map((w) => [w.id, options.dirtyByWorktreeId?.[w.id] ?? []])
  )

  return defineFixture({
    width: options.width ?? 520,
    store: {
      repos,
      worktreesByRepo,
      worktreeLineageById: lineageEntries,
      gitStatusByWorktree,
      deleteStateByWorktreeId: options.deleteState ? { [parent.id]: options.deleteState } : {},
      activeModal: 'delete-worktree',
      modalData:
        children.length > 0
          ? {
              worktreeId: parent.id,
              worktreeDeleteIdentities: toWorktreeDeleteIdentities([parent]),
              lineageDeleteIdentities: identities,
              lineagePreserveIdentities: identities
            }
          : { worktreeId: parent.id }
    },
    setup: () => {
      window.api.git.status = async (req) => {
        const worktreePath = typeof req === 'string' ? req : req.worktreePath
        if (pendingStatus.has(worktreePath)) {
          return new Promise<GitStatusResult>(() => {})
        }
        if (options.statusByPath?.[worktreePath]) {
          return options.statusByPath[worktreePath]
        }
        return {
          entries: [],
          conflictOperation: 'unknown'
        }
      }
      window.api.git.atRiskLocalFiles = async ({
        worktreePath
      }): Promise<WorktreeAtRiskLocalFiles> => {
        if (pendingLocal.has(worktreePath)) {
          return new Promise<WorktreeAtRiskLocalFiles>(() => {})
        }
        if (unsupportedLocal.has(worktreePath)) {
          throw new RuntimeRpcCallError({
            id: 'fixture-rpc',
            ok: false,
            error: {
              code: 'method_not_found',
              message: 'git.atRiskLocalFiles unsupported'
            }
          })
        }
        const paths = options.localFilesByPath?.[worktreePath] ?? []
        return { count: paths.length, paths, samplePaths: paths.slice(0, 3), complete: true }
      }
    },
    render: () => (
      <div className={`${options.heightClassName ?? 'h-[480px]'} bg-background`}>
        <DeleteWorktreeDialog />
      </div>
    ),
    interact
  })
}

export const nothingAtRisk = lineageFixture()

export const localOnlyFiles = lineageFixture({
  localFilesByPath: {
    [parentWorktree.path]: parentLocalFiles,
    [childOne.path]: childLocalFiles,
    [childTwo.path]: childLocalFiles
  }
})

export const dirtyAndUnavailableSibling = lineageFixture({
  uncachedWorktreeIds: [childTwo.id],
  dirtyByWorktreeId: { [childOne.id]: dirtyEntries },
  statusByPath: {
    [childTwo.path]: {
      entries: [],
      conflictOperation: 'unknown',
      readError: 'fatal: not a git repository'
    }
  },
  localFilesByPath: {
    [parentWorktree.path]: parentLocalFiles,
    [childOne.path]: childLocalFiles,
    [childTwo.path]: childLocalFiles
  },
  heightClassName: 'h-[520px]'
})

export const scanPending = lineageFixture(
  {
    uncachedWorktreeIds: [childOne.id, childTwo.id],
    pendingStatusPaths: [childOne.path, childTwo.path],
    pendingLocalFilePaths: [parentWorktree.path, childOne.path, childTwo.path],
    heightClassName: 'h-[500px]'
  },
  () => {
    document.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()
  }
)

export const runningAgentFailure = lineageFixture({
  deleteState: {
    isDeleting: false,
    error: `${RUNNING_AGENT_SESSION_REMOVAL_PREFIX} session-42 (claude-code). ${WORKTREE_TEARDOWN_FORCE_HINT}`,
    canForceDelete: true,
    forceDeleteReason: 'running-agent-session'
  },
  heightClassName: 'h-[480px]'
})

export const detachFailureLongMessage = lineageFixture(
  {
    deleteState: {
      isDeleting: false,
      error:
        "Could not detach all child workspaces. The parent was not deleted. Couldn't keep fix-terminal-scroll-sync: another window changed workspaces.",
      canForceDelete: false,
      forceDeleteReason: null
    },
    heightClassName: 'h-[500px]'
  },
  () => {
    document.querySelector<HTMLButtonElement>('button[role="checkbox"]')?.click()
  }
)

export const gitLockFailure = lineageFixture({
  deleteState: {
    isDeleting: false,
    error: `${LOCKED_WORKTREE_REMOVAL_PREFIX} Lock reason: active release build. Run git worktree unlock <worktree-path> from its repository, then retry deletion.`,
    canForceDelete: false,
    forceDeleteReason: null
  },
  heightClassName: 'h-[500px]'
})

export const keepChildrenWithGrandchild = lineageFixture(
  {
    children: [childOne, grandchildOne],
    lineageParentByChildId: {
      [childOne.id]: parentWorktree,
      [grandchildOne.id]: childOne
    },
    heightClassName: 'h-[560px]'
  },
  () => {
    document.querySelector<HTMLButtonElement>('button[role="checkbox"]')?.click()
    document.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()
    window.setTimeout(() => {
      const rowButtons = Array.from(
        document.querySelectorAll<HTMLButtonElement>('ul button[aria-expanded="false"]')
      )
      rowButtons[1]?.click()
      rowButtons[2]?.click()
    }, 30)
  }
)

export const longNamesNarrow = lineageFixture({
  parent: longParent,
  children: [longChildOne, longChildTwo],
  dirtyByWorktreeId: { [longChildOne.id]: dirtyEntries },
  localFilesByPath: {
    [longParent.path]: parentLocalFiles,
    [longChildOne.path]: childLocalFiles,
    [longChildTwo.path]: childLocalFiles
  },
  width: 440,
  heightClassName: 'h-[540px]'
})

export const positiveSubtotalWithUnsupportedSibling = lineageFixture({
  dirtyByWorktreeId: { [childOne.id]: dirtyEntries },
  unsupportedLocalFilePaths: [childTwo.path],
  localFilesByPath: {
    [parentWorktree.path]: parentLocalFiles,
    [childOne.path]: childLocalFiles
  },
  heightClassName: 'h-[520px]'
})

export const positiveSubtotalWithPendingSibling = lineageFixture({
  uncachedWorktreeIds: [childTwo.id],
  dirtyByWorktreeId: { [childOne.id]: dirtyEntries },
  pendingStatusPaths: [childTwo.path],
  pendingLocalFilePaths: [childTwo.path],
  localFilesByPath: {
    [parentWorktree.path]: parentLocalFiles,
    [childOne.path]: childLocalFiles
  },
  heightClassName: 'h-[520px]'
})

export const splitReview = localOnlyFiles
