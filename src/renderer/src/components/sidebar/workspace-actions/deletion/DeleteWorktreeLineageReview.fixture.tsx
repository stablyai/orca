import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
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

function makeFixtureWorktree(idSuffix: string, displayName: string, path: string): Worktree {
  return {
    id: `${appRepo.id}::${path}`,
    instanceId: `inst-${idSuffix}`,
    repoId: appRepo.id,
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
    lastActivityAt: 0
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
    dirtyByWorktreeId?: Record<string, GitStatusEntry[]>
    unpushedByWorktreeId?: Record<string, number>
    localFilesByPath?: Record<string, string[]>
    deleteState?: WorktreeDeleteState
    width?: number
    heightClassName?: string
  } = {},
  interact?: (frame: HTMLElement) => void
) {
  const parent = options.parent ?? parentWorktree
  const children = options.children ?? [childOne, childTwo]
  const all = [parent, ...children]
  const identities = toWorktreeDeleteIdentities(all)
  const lineageEntries = Object.fromEntries(
    children.map((child) => [
      child.id,
      {
        worktreeId: child.id,
        worktreeInstanceId: child.instanceId ?? child.id,
        parentWorktreeId: parent.id,
        parentWorktreeInstanceId: parent.instanceId ?? parent.id,
        origin: 'manual' as const,
        capture: { source: 'manual-action' as const, confidence: 'explicit' as const },
        createdAt: 1
      }
    ])
  )
  const remoteStatuses = Object.fromEntries(
    Object.entries(options.unpushedByWorktreeId ?? {}).map(([worktreeId, ahead]) => [
      worktreeId,
      {
        hasUpstream: true,
        upstreamName: 'origin/main',
        ahead,
        behind: 0,
        hasConfiguredPushTarget: true,
        behindCommitsArePatchEquivalent: false
      }
    ])
  )
  return defineFixture({
    width: options.width ?? 640,
    store: {
      repos: [appRepo],
      worktreesByRepo: { [appRepo.id]: all },
      worktreeLineageById: lineageEntries,
      gitStatusByWorktree: Object.fromEntries(
        all.map((w) => [w.id, options.dirtyByWorktreeId?.[w.id] ?? []])
      ),
      remoteStatusesByWorktree: remoteStatuses,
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
      window.api.git.status = async () => ({ entries: [], conflictOperation: 'unknown' })
      window.api.git.atRiskLocalFiles = async ({
        worktreePath
      }): Promise<WorktreeAtRiskLocalFiles> => {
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

export const localOnlyFilesExpanded = lineageFixture(
  {
    localFilesByPath: {
      [parentWorktree.path]: parentLocalFiles,
      [childOne.path]: childLocalFiles,
      [childTwo.path]: childLocalFiles
    },
    heightClassName: 'h-[540px]'
  },
  () => {
    const summaryBtn = document.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')
    summaryBtn?.click()
  }
)

export const uncommittedAndUnpushed = lineageFixture({
  dirtyByWorktreeId: { [childOne.id]: dirtyEntries },
  unpushedByWorktreeId: { [childOne.id]: 2 },
  localFilesByPath: {
    [parentWorktree.path]: ['.tmp/'],
    [childOne.path]: ['.cache-local/'],
    [childTwo.path]: ['.tmp/']
  },
  heightClassName: 'h-[520px]'
})

export const noChildren = lineageFixture({
  children: [],
  localFilesByPath: {
    [parentWorktree.path]: childLocalFiles
  },
  heightClassName: 'h-[360px]'
})

export const failedDelete = lineageFixture({
  dirtyByWorktreeId: { [childOne.id]: [dirtyEntries[0]] },
  deleteState: {
    isDeleting: false,
    error:
      "fatal: '/Users/alex/projects/app/fix-terminal-scroll-sync' contains modified or untracked files, use --force to delete it",
    canForceDelete: true,
    forceDeleteReason: 'dirty'
  },
  heightClassName: 'h-[540px]'
})

export const longNamesNarrow = lineageFixture({
  parent: longParent,
  children: [longChildOne, longChildTwo],
  localFilesByPath: {
    [longParent.path]: parentLocalFiles,
    [longChildOne.path]: childLocalFiles,
    [longChildTwo.path]: childLocalFiles
  },
  width: 520,
  heightClassName: 'h-[420px]'
})

export const splitReview = localOnlyFiles

export const nestedChild = lineageFixture({
  children: [
    makeFixtureWorktree('nested-child', 'nested-child', `${parentWorktree.path}/nested-child`)
  ],
  localFilesByPath: {
    [`${parentWorktree.path}/nested-child`]: childLocalFiles
  }
})
