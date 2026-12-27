import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DetectedWorktree } from '../../../../../../shared/worktree/types'
import WorktreeVisibilityDialog from './WorktreeVisibilityDialog'

const REPO_PATH = '/Users/me/orca/orca'
const AGENTS_ROOT = '/Users/me/agents/worktrees'
const LONG_ROOT =
  '/Volumes/External SSD (Archive)/engineering/scratch-worktrees-for-long-running-agent-reviews'
const BRANCHES = [
  'fu/s',
  'docs/android-apk-0-0-73',
  'orca',
  'revert/56491-popover-links',
  'fix/terminal-scrollback',
  'feat/relay-edge-apac',
  'chore/bump-electron-39',
  'perf/sidebar-virtualize',
  'fix/ssh-reconnect-loop',
  'feat/checkpoint-rewind',
  'refactor/visibility-sources',
  'fix/bots-first-card'
]
const LONG_NAME = 'feature/extremely-long-branch-name-for-external-worktree-recovery-review'
const LONG_PATH =
  '/private/tmp/claude-501/-Users-me-Documents-projects-some-very-deeply-nested-monorepo-checkout/tasks/agent-run-0042/feature-extremely-long-branch-name'

const baseRepo: Repo = {
  id: 'orca',
  path: REPO_PATH,
  displayName: 'orca',
  badgeColor: '',
  addedAt: 1,
  kind: 'git'
}

function branchAt(index: number): string {
  const name = BRANCHES[index % BRANCHES.length]
  const round = Math.floor(index / BRANCHES.length)
  return round ? `${name}-${round + 1}` : name
}

function worktree(path: string, name: string, visible: boolean): DetectedWorktree {
  return {
    id: `orca::${path}`,
    repoId: 'orca',
    path,
    displayName: name,
    branch: name,
    head: 'abc123',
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
    lastActivityAt: 1,
    ownership: 'external',
    selectedCheckout: false,
    visible
  }
}

/** One Claude Code worktree in eight, a few under the custom root, the rest elsewhere. */
function seedWorktrees(
  count: number,
  { claudeShown, custom, longest }: { claudeShown: boolean; custom: boolean; longest: boolean }
): DetectedWorktree[] {
  const claude = count >= 12 ? Math.round(count / 8) : 0
  const agents = custom && count >= 12 ? Math.max(1, Math.round(count / 25)) : 0
  const rows: DetectedWorktree[] = []
  for (let i = 0; i < count; i += 1) {
    const name = longest && i === claude ? LONG_NAME : branchAt(i)
    const slug = name.replaceAll('/', '-')
    if (i < claude) {
      rows.push(worktree(`${REPO_PATH}/.claude/worktrees/${slug}`, name, claudeShown))
    } else if (i < claude + agents) {
      rows.push(worktree(`${longest ? LONG_ROOT : AGENTS_ROOT}/${slug}`, name, false))
    } else {
      const path =
        longest && i === claude + agents
          ? LONG_PATH
          : i % 3 === 0
            ? `/private/tmp/orca-rebase-${87957 + i}`
            : `/private/tmp/claude-501/-Users-me-projects-orca/${slug}`
      rows.push(worktree(path, name, false))
    }
  }
  return rows
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 300))

/** Writes land in the store; the next scan marks shown sources and imported paths visible. */
async function updateRepoInStore(
  repoId: string,
  updates: Parameters<AppState['updateRepo']>[1]
): Promise<boolean> {
  await settle()
  useAppStore.setState((state) => ({
    repos: state.repos.map((repo) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture writes only the visibility and inbox fields Repo declares.
      repo.id === repoId ? ({ ...repo, ...updates } as Repo) : repo
    )
  }))
  return true
}

async function rescanFromStore(failed: boolean): Promise<boolean> {
  await settle()
  if (failed) {
    return false
  }
  useAppStore.setState((state) => {
    const repo = state.repos[0]
    const listing = state.detectedWorktreesByRepo[repo.id]
    if (!listing) {
      return {}
    }
    const imported = new Set(repo.importedExternalWorktreePaths ?? [])
    const preferences = repo.worktreeVisibilitySourcePreferences
    const isShown = (path: string): boolean =>
      imported.has(path) ||
      (path.includes('/.claude/worktrees/')
        ? preferences?.builtIn?.claude === 'show'
        : path.startsWith(AGENTS_ROOT) || path.startsWith(LONG_ROOT)
          ? preferences?.custom?.agents === 'show'
          : repo.externalWorktreeVisibility === 'show')
    return {
      detectedWorktreesByRepo: {
        ...state.detectedWorktreesByRepo,
        [repo.id]: {
          ...listing,
          worktrees: listing.worktrees.map((worktree) => ({
            ...worktree,
            visible: isShown(worktree.path)
          }))
        }
      }
    }
  })
  return true
}

function dialogFixture(
  count: number,
  {
    claudeShown = false,
    custom = false,
    longest = false,
    failed = false
  }: { claudeShown?: boolean; custom?: boolean; longest?: boolean; failed?: boolean } = {}
) {
  const repo: Repo = {
    ...baseRepo,
    ...(claudeShown
      ? { worktreeVisibilitySourcePreferences: { builtIn: { claude: 'show' } } }
      : {}),
    ...(custom
      ? {
          customWorktreeVisibilitySources: [
            { id: 'agents', rootPath: longest ? LONG_ROOT : AGENTS_ROOT }
          ]
        }
      : {})
  }
  return defineFixture({
    width: 640,
    store: {
      activeModal: 'worktree-visibility',
      modalData: { repoId: repo.id },
      repos: [repo],
      detectedWorktreesByRepo: {
        [repo.id]: {
          repoId: repo.id,
          authoritative: true,
          source: 'git',
          worktrees: seedWorktrees(count, { claudeShown, custom, longest })
        }
      },
      // Fixtures have no runtime: scans and writes go through the store after a short delay.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dialog only awaits the boolean overload.
      fetchWorktrees: (() => rescanFromStore(failed)) as unknown as AppState['fetchWorktrees'],
      updateRepo: updateRepoInStore
    },
    render: () => (
      <div className="h-[420px] bg-background">
        <WorktreeVisibilityDialog />
      </div>
    )
  })
}

export const none = dialogFixture(0)
export const one = dialogFixture(1)
export const twelve = dialogFixture(12, { custom: true })
export const many = dialogFixture(144, { claudeShown: true, custom: true })
export const huge = dialogFixture(600, { claudeShown: true, custom: true })
export const longest = dialogFixture(144, { claudeShown: true, custom: true, longest: true })
export const failed = dialogFixture(12, { failed: true })
