import {
  indexedDbConnection,
  settledRequest,
  committedTransaction
} from '@/app-shell/storage/indexeddb-connection'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'

export type SavedThread = {
  archived?: boolean
  done?: boolean
  turn?: number
  reopenedAt?: number
  protectedFromCompletion?: boolean
  key: string
  host: ExecutionHostId
  workspace: string
  agent: string
  title: string
  at: number
  chat: string | null
  provider: string | null
  pane: string
}
export type SidebarThread = AgentPaneThread & { saved?: SavedThread }

const STORE = 'threads'
let connect: (() => Promise<IDBDatabase>) | undefined
function database() {
  connect ??= indexedDbConnection(indexedDB, 'orca-thread-history', 1, (db) => {
    db.createObjectStore(STORE, { keyPath: ['profile', 'key'] }).createIndex('profile', 'profile')
  })
  return connect()
}

export async function readHistory(profile: string): Promise<SavedThread[]> {
  const db = await database()
  return settledRequest(db.transaction(STORE).objectStore(STORE).index('profile').getAll(profile))
}

export async function saveChanges(profile: string, rows: SavedThread[], removed: string[]) {
  const db = await database()
  const tx = db.transaction(STORE, 'readwrite')
  const store = tx.objectStore(STORE)
  for (const key of removed) {
    store.delete([profile, key])
  }
  for (const row of rows) {
    store.put({ ...row, profile })
  }
  await committedTransaction(tx)
}

export function describe(
  thread: AgentPaneThread,
  reported: string | undefined
): SavedThread | null {
  const { paneKey: pane, agentType: agent, worktree, tab } = thread
  const chat = chatPaneKeySessionId(pane)
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  if (!chat && !entry) {
    return null
  }
  const provider = chat ? null : (entry?.providerSession?.id ?? reported ?? null)
  const host = getWorktreeExecutionHostId(worktree, thread.repo ?? undefined)
  const workspace = worktree.id
  const key = JSON.stringify([
    host,
    workspace,
    ...(chat ? ['chat', chat] : ['terminal', agent, provider ?? pane])
  ])
  return {
    key,
    host,
    workspace,
    agent,
    chat,
    provider,
    pane,
    title: thread.paneTitle,
    turn: entry?.turnStartedAt ?? (entry?.state === 'working' ? entry.stateStartedAt : undefined),
    protectedFromCompletion: Boolean(
      thread.currentAgentState ||
      thread.unread ||
      !entry ||
      ['working', 'blocked', 'waiting'].includes(entry.state)
    ),

    at: thread.latestTimestamp || tab.createdAt
  }
}

const closedRows = new WeakMap<SavedThread, SidebarThread>()

export function closedThread(
  saved: SavedThread,
  worktree: Worktree,
  store: ActivityThreadSnapshot['storeData']
): SidebarThread {
  const repo = findIndexedRepoOwnerForHost(store.repos, worktree.repoId, saved.host)
  const cached = closedRows.get(saved)
  if (cached && cached.worktree === worktree && cached.repo === repo) {
    return cached
  }
  const id = `history:${saved.key}`
  const thread: SidebarThread = {
    saved,
    paneKey: id,
    worktree,
    repo,
    paneTitle: saved.title,
    agentType: saved.agent,
    latestTimestamp: saved.at,
    tab: {
      id,
      worktreeId: saved.workspace,
      createdAt: saved.at,
      ptyId: null,
      title: saved.title,
      customTitle: null,
      color: null,
      sortOrder: 0
    },
    unread: false,
    events: [],
    latestEvent: null,
    currentAgentEntry: null,
    currentAgentState: null,
    responsePreview: ''
  }
  closedRows.set(saved, thread)
  return thread
}

const WEEK = 7 * 24 * 60 * 60 * 1000

export function settleInactive(row: SavedThread, now: number): SavedThread {
  if (
    row.done ||
    row.archived ||
    row.protectedFromCompletion ||
    row.at <= 0 ||
    now - Math.max(row.at, row.reopenedAt ?? 0) < WEEK
  ) {
    return row
  }
  return { ...row, done: true }
}

export function mergeThread(
  row: SavedThread,
  old: SavedThread | undefined,
  provisional: SavedThread | undefined,
  now: number,
  named: boolean
): SavedThread {
  const prior =
    provisional && old && provisional.turn && provisional.turn > (old.turn || old.at)
      ? provisional
      : (old ?? provisional)
  const newTurn = !!prior && !!row.turn && row.turn > (prior.turn || prior.at)
  const turn = Math.max(row.turn ?? 0, prior?.turn ?? 0)
  const done = newTurn ? false : (prior?.done ?? prior?.archived ?? false)
  const at = Math.max(old?.at ?? 0, prior?.at ?? 0, row.at)
  const title = prior && prior.at > row.at && !newTurn && !named ? prior.title : row.title
  const reopenedAt = newTurn ? now : prior?.reopenedAt
  if (
    old &&
    old.at === at &&
    old.title === title &&
    old.pane === row.pane &&
    old.agent === row.agent &&
    old.done === done &&
    old.turn === turn &&
    old.reopenedAt === reopenedAt &&
    old.protectedFromCompletion === row.protectedFromCompletion
  ) {
    return settleInactive(old, now)
  }
  return settleInactive(
    {
      ...row,
      title,
      at,
      archived: undefined,
      done,
      turn,
      reopenedAt
    },
    now
  )
}
