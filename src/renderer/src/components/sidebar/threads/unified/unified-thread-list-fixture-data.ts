// Two projects, a folder project and a thread without a project, holding every kind of row the thread list draws.
import type { AgentStatusState } from '#shared/agent-status/contracts/agent-status-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { THREAD_HOME_GROUP_PREFIX } from '#shared/folder-workspaces/thread-home'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { PendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation'
import { makeWorktree } from '../../worktree-card-slot-fixture-seeds'
import { closedThread } from '../closed-thread'
import type { SavedThread, SidebarThread } from '../thread-record'

const now = Date.now()
const MIN = 60_000

export const REPOS: Repo[] = [
  { id: 'orca', path: '/repo/orca', displayName: 'orca', badgeColor: '#737373', addedAt: 0 },
  { id: 'shop', path: '/repo/shop', displayName: 'storefront', badgeColor: '#2563eb', addedAt: 0 },
  {
    id: 'long',
    path: '/repo/long',
    displayName: 'a-project-with-a-really-long-name',
    badgeColor: '#16a34a',
    addedAt: 0
  }
]

function workspace(
  repoId: string,
  name: string,
  main = false,
  workspaceStatus = 'in-progress'
): Worktree {
  const id = `${repoId}-${name}`
  return {
    ...makeWorktree({ id, name, agents: [] }, now),
    repoId,
    path: `/repo/${repoId}/${name}`,
    isMainWorktree: main,
    workspaceStatus,
    ...(main ? { branch: 'main' } : {})
  }
}

const checkout = workspace('orca', 'checkout-flow')
const docs = workspace('orca', 'docs-refresh', false, 'in-review')
const orcaMain = workspace('orca', 'main', true)
const retry = workspace('shop', 'retry-queue', false, 'completed')
/** Workspaces with no thread. */
export const search = workspace('orca', 'search-index')
export const WORKTREES: Record<string, Worktree[]> = {
  orca: [orcaMain, checkout, docs, search, workspace('orca', 'ab-test-banner')],
  shop: [workspace('shop', 'main', true), retry],
  long: [workspace('long', 'main', true)]
}

export const FOLDER_GROUP: ProjectGroup = {
  id: 'billing',
  name: 'billing-docs',
  parentPath: '/work/billing',
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list reads only these fields.
export const FOLDER = {
  id: 'billing-rewrite',
  projectGroupId: FOLDER_GROUP.id,
  name: 'Billing rewrite',
  folderPath: '/work/billing',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
} as FolderWorkspace

/** Client work > Research, each around a project of its own. */
export const PROJECT_GROUPS: ProjectGroup[] = [
  FOLDER_GROUP,
  { ...FOLDER_GROUP, id: 'client', name: 'Client work', parentPath: null, createdFrom: 'manual' },
  {
    ...FOLDER_GROUP,
    id: 'research',
    name: 'Research',
    parentPath: null,
    parentGroupId: 'client',
    createdFrom: 'manual'
  }
]

function thread(
  id: string,
  paneTitle: string,
  agentType: SidebarThread['agentType'],
  state: AgentStatusState | 'failed',
  minutesAgo: number,
  worktree: Worktree,
  unread = false
): SidebarThread {
  const paneKey = `launch-${id}`
  const at = now - minutesAgo * MIN
  const live = state === 'working' || state === 'blocked' || state === 'waiting' ? state : null
  const entry = {
    state: live ?? ('done' as const),
    prompt: '',
    updatedAt: at,
    stateStartedAt: at,
    paneKey,
    stateHistory: [],
    agentType,
    ...(state === 'failed'
      ? {
          mainAgent: {
            state: 'done' as const,
            outcome: 'failure' as const,
            stateStartedAt: at
          }
        }
      : {})
  }
  return {
    paneKey,
    paneTitle,
    worktree,
    repo: REPOS.find((repo) => repo.id === worktree.repoId) ?? null,
    tab: {
      id,
      ptyId: null,
      worktreeId: worktree.id,
      title: agentType,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: at
    },
    agentType,
    currentAgentState: live,
    currentAgentEntry: live ? entry : null,
    ...(live ? {} : { paneEntry: entry }),
    responsePreview: '',
    latestTimestamp: at,
    latestEvent: null,
    events: [],
    unread
  }
}

export const OPEN_THREADS = [
  thread('runner', 'Which runner should this use?', 'codex', 'blocked', 9, docs),
  thread(
    'totals',
    'Fix the failing totals in the checkout summary',
    'claude',
    'working',
    2,
    checkout
  ),
  thread('currency', 'Added the currency test', 'codex', 'done', 12, checkout, true),
  thread('guide', 'Updated the guide', 'claude', 'done', 26, docs),
  thread('lockfile', 'Audit the lockfile', 'codex', 'failed', 40, orcaMain),
  thread('flags', 'Explain the feature flags', 'gemini', 'done', 70, orcaMain),
  thread('sprite', 'Move icons to a sprite', 'claude', 'done', 90, checkout),
  thread('fuzz', 'Fuzz the retry timer', 'claude', 'done', 600, checkout),
  thread('oldest', 'The oldest open thread', 'claude', 'done', 900, checkout),
  thread('cards', 'Retry failed card payments', 'claude', 'waiting', 3, retry)
]

function creation(
  creationId: string,
  request: Partial<PendingWorktreeCreation['request']>,
  patch: Partial<PendingWorktreeCreation> = {}
): PendingWorktreeCreation {
  return {
    creationId,
    phase: 'creating',
    status: 'creating',
    startedAt: now,
    indeterminate: false,
    loaderVisible: true,
    request: {
      repoId: 'orca',
      name: 'swordtail',
      nameWasGenerated: true,
      setupDecision: 'inherit',
      agent: 'claude',
      pendingFirstAgentMessageRename: true,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null,
      ...request
    },
    ...patch
  }
}

/** Threads whose workspace is still being created; the first one is in front. */
export const CREATIONS: PendingWorktreeCreation[] = [
  creation('message', {
    name: 'release-notes',
    nameWasGenerated: false,
    quickPrompt: 'Collapse the release notes by default and say so at the top'
  }),
  creation('chat', { agent: 'codex', repoId: 'shop' }, { phase: 'fetching' }),
  creation(
    'shell',
    { agent: null },
    { checkoutProgress: { percent: 62, completed: 62, total: 100 } }
  ),
  creation(
    'broken',
    { name: 'ui-fixes', nameWasGenerated: false },
    { status: 'error', error: 'A branch named ui-fixes already exists in this repository' }
  )
]

const threadHome = getFolderWorkspaceWorktree({
  ...FOLDER,
  id: 'home',
  projectGroupId: `${THREAD_HOME_GROUP_PREFIX}fixture`,
  name: 'Home',
  folderPath: '/home/test/threads'
})
export const NO_PROJECT_THREAD = thread(
  'queue',
  'Compare queue libraries',
  'claude',
  'working',
  1,
  threadHome
)

const CLOSED_TITLE = 'A closed thread from before'
export const CLOSED = [
  closedThread(
    {
      key: 'closed',
      host: 'local',
      workspace: docs.id,
      agent: 'claude',
      title: CLOSED_TITLE,
      at: now - 30 * MIN,
      chat: null,
      provider: 'session',
      pane: 'gone'
    },
    docs,
    { repos: REPOS }
  )
]

export const TERMINAL: SidebarThread = {
  ...thread('shell', 'pnpm dev', 'unknown', 'done', 4, retry),
  paneKey: 'shell-shell',
  plainTerminal: true,
  paneEntry: undefined
}

const saved = (row: SidebarThread, snooze: Partial<SavedThread>): SavedThread => ({
  key: row.paneKey,
  host: 'local',
  workspace: row.worktree.id,
  agent: row.agentType,
  title: row.paneTitle,
  at: row.latestTimestamp,
  chat: null,
  provider: 'session',
  pane: row.paneKey,
  ...snooze
})

export const SNOOZED = [
  thread('flaky', 'Look at the flaky upload test again', 'codex', 'done', 200, checkout),
  thread('bundle', 'Shrink the bundle', 'claude', 'working', 30, retry),
  thread('later', 'Decide on the new logo', 'claude', 'done', 700, docs)
]

/** The snoozed threads wake in 3 hours, in 2 days and in 10 days; "Updated the guide" just did. */
export const SNOOZE_RECORDS = new Map([
  [SNOOZED[0].paneKey, saved(SNOOZED[0], { snoozedUntil: now + 175 * MIN })],
  [SNOOZED[1].paneKey, saved(SNOOZED[1], { snoozedUntil: now + 40 * 60 * MIN })],
  [SNOOZED[2].paneKey, saved(SNOOZED[2], { snoozedUntil: now + 10 * 24 * 60 * MIN })],
  ['launch-guide', saved(OPEN_THREADS[3], { wokeAt: now })]
])

export const ARCHIVED = [
  thread('spike', 'Old checkout spike', 'claude', 'done', 3000, checkout),
  thread('cleanup', 'Old shop cleanup', 'codex', 'done', 4000, retry)
]
