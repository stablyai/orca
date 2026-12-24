import {
  indexedDbConnection,
  settledRequest,
  committedTransaction
} from '@/app-shell/storage/indexeddb-connection'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isAgentStatusHeldOpenByChildWork } from '../../../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'

export type PendingClose = { revision?: number } & (
  | { kind: 'chat'; tabId?: string }
  | { kind: 'terminal'; handle: string; ptyId: string; incarnationId?: string | null; pane: string }
)

export type SavedThread = {
  pendingClose?: PendingClose
  deleted?: boolean
  archived?: boolean
  done?: boolean
  completionAt?: number
  turn?: number
  reopenedAt?: number
  /** When its idle CLI last reopened the session; a resume opens no turn. */
  resumedAt?: number
  protectedFromCompletion?: boolean
  /** Set on the thread of an automation run: `over` moves it to Done once; then it is `spent`. */
  automationRun?: 'running' | 'over' | 'spent'
  key: string
  host: ExecutionHostId
  workspace: string
  agent: string
  title: string
  /** The title is only the sidebar's label for a chat without a name. */
  untitled?: boolean
  at: number
  chat: string | null
  cwd?: string
  provider: string | null
  pane: string
}
export type SidebarThread = AgentPaneThread & {
  saved?: SavedThread
  untitledChat?: boolean
  /** The pane has no name for its resumed session yet; a saved one is better. */
  standInTitle?: boolean
}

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
  thread: SidebarThread,
  reported: string | undefined,
  automationRuns?: ReadonlySet<string>
): SavedThread | null {
  const { paneKey: pane, agentType: agent, worktree, tab } = thread
  const chat = chatPaneKeySessionId(pane)
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  if (!chat && !entry && pane !== `launch-${tab.id}`) {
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
    cwd: entry?.providerSession?.cwd,
    pane,
    title: thread.paneTitle,
    untitled: thread.untitledChat || undefined,
    turn:
      entry?.turnStartedAt ??
      // A conversation command or background child work keeps the row working without a request turn.
      (entry?.state === 'working' && !entry.commandOnly && !isAgentStatusHeldOpenByChildWork(entry)
        ? entry.stateStartedAt
        : undefined),
    resumedAt: entry?.hasEarlierTurns ? entry.mainAgent?.stateStartedAt : undefined,
    protectedFromCompletion: Boolean(
      thread.currentAgentState ||
      thread.unread ||
      !entry ||
      ['working', 'blocked', 'waiting'].includes(entry.state)
    ),
    automationRun: automationRuns?.has(chat ?? parsePaneKey(pane)?.leafId ?? '')
      ? entry?.state === 'done' && !entry.sessionBoundary && !entry.restoredUnconfirmed
        ? 'over'
        : 'running'
      : undefined,
    at: thread.latestTimestamp || tab.createdAt
  }
}

const WEEK = 7 * 24 * 60 * 60 * 1000

export function completionDeadline(row: SavedThread) {
  if (row.automationRun === 'over' && !row.done && !row.completionAt) {
    return 0
  }
  return row.done || row.archived || row.protectedFromCompletion || row.at <= 0
    ? Infinity
    : Math.max(row.at, row.reopenedAt ?? 0) + WEEK
}

/** What protects a thread ends with its pane, except a stop that is still unconfirmed. */
export function closedDeadline(row: SavedThread) {
  return completionDeadline(row.pendingClose ? row : { ...row, protectedFromCompletion: false })
}

/** Only a run's own first work counts: a thread that left or reached Done before is a normal one. */
function automationRunOf(row: SavedThread, prior: SavedThread | undefined) {
  const run = row.automationRun ?? prior?.automationRun
  return run && (prior?.completionAt || prior?.automationRun === 'spent') ? 'spent' : run
}

/** A later conversation in a run's pane is the person's own. */
export function firstInPane(row: SavedThread, ...saved: ReadonlyMap<string, SavedThread>[]) {
  return row.automationRun &&
    saved.some((rows) =>
      [...rows.values()].some(
        (other) => other.pane === row.pane && other.automationRun !== 'running'
      )
    )
    ? { ...row, automationRun: 'spent' as const }
    : row
}

export function settleInactive(row: SavedThread, now: number): SavedThread {
  if (now < completionDeadline(row)) {
    return row
  }
  return { ...row, done: true, completionAt: Math.max(now, row.at) }
}

function reconcileCompletion(row: SavedThread, other: SavedThread): SavedThread {
  if (other.turn && other.turn > (row.turn || row.at)) {
    return { ...other, key: row.key }
  }
  if (row.turn && row.turn > (other.turn || other.at)) {
    return row
  }
  if (row.deleted || other.deleted) {
    return row.deleted ? row : { ...other, key: row.key }
  }
  const latest = other.at > row.at ? other : row
  const choice = (other.completionAt ?? 0) > (row.completionAt ?? 0) ? other : row
  return {
    ...latest,
    pendingClose: row.pendingClose ?? other.pendingClose,
    key: row.key,
    turn: Math.max(row.turn ?? 0, other.turn ?? 0),
    completionAt: choice.completionAt,
    done: choice.done,
    archived: choice.archived,
    reopenedAt: choice.reopenedAt
  }
}

export function pendingLaunchForPane(
  row: SavedThread,
  tab: Pick<SidebarThread['tab'], 'id' | 'createdAt' | 'launchAgent'>,
  lookup: (key: string) => SavedThread | undefined
) {
  if (row.chat) {
    return
  }
  const pane = `launch-${tab.id}`
  const agent = tab.launchAgent ?? row.agent
  const key = JSON.stringify([row.host, row.workspace, 'terminal', agent, pane])
  const launch = lookup(key)
  if (
    launch?.pane === pane &&
    launch.at === tab.createdAt &&
    launch.pendingClose?.kind === 'terminal' &&
    launch.pendingClose.pane === row.pane
  ) {
    return launch
  }
  return undefined
}

export function mergeThread(
  row: SavedThread,
  old: SavedThread | undefined,
  provisional: SavedThread | undefined,
  now: number,
  named: boolean,
  standInTitle = false,
  stopSettled = false
): SavedThread {
  const prior =
    provisional && old && provisional !== old
      ? reconcileCompletion(old, provisional)
      : (old ?? provisional)
  const newTurn = !!prior && !!row.turn && row.turn > (prior.turn || prior.at)
  const pendingClose = newTurn || stopSettled ? undefined : prior?.pendingClose
  const turn = Math.max(row.turn ?? 0, prior?.turn ?? 0)
  const provider = row.provider ?? (newTurn ? null : (old?.provider ?? null))
  const cwd = row.cwd ?? (newTurn ? undefined : prior?.cwd)
  const completionAt = newTurn ? undefined : prior?.completionAt
  const done = newTurn ? false : (prior?.done ?? prior?.archived ?? false)
  const at = Math.max(old?.at ?? 0, prior?.at ?? 0, row.at)
  const keepsTitle =
    standInTitle ||
    (row.untitled && !prior?.untitled) ||
    (!!prior && prior.at > row.at && !newTurn && !named)
  const title = (keepsTitle && prior?.title) || row.title
  const untitled = title === row.title ? row.untitled : prior?.untitled
  const reopenedAt = newTurn ? now : prior?.reopenedAt
  const automationRun = automationRunOf(row, prior)
  if (
    old &&
    old.at === at &&
    old.title === title &&
    old.untitled === untitled &&
    old.pane === row.pane &&
    old.provider === provider &&
    old.cwd === cwd &&
    old.pendingClose === pendingClose &&
    old.agent === row.agent &&
    old.done === done &&
    old.completionAt === completionAt &&
    old.turn === turn &&
    old.reopenedAt === reopenedAt &&
    old.resumedAt === row.resumedAt &&
    old.automationRun === automationRun &&
    old.protectedFromCompletion === row.protectedFromCompletion
  ) {
    return settleInactive(old, now)
  }
  return settleInactive(
    {
      ...row,
      pendingClose,
      provider,
      cwd,
      title,
      untitled,
      at,
      archived: undefined,
      done,
      completionAt,
      turn,
      reopenedAt,
      automationRun
    },
    now
  )
}

// A pane can disappear while its provider ID and Done write are both settling.
export function migrateThreadKeys(original: Map<string, SavedThread>, saving: ReadonlySet<string>) {
  let rows: Map<string, SavedThread> | undefined
  const removed: string[] = []
  const updates = new Map<string, SavedThread>()
  const pendingChats: SavedThread[] = []
  for (const row of original.values()) {
    if (row.pendingClose?.kind === 'chat') {
      pendingChats.push(row)
    }
    if (!row.provider || saving.has(row.key)) {
      continue
    }
    const key = JSON.stringify([row.host, row.workspace, 'terminal', row.agent, row.provider])
    if (key === row.key) {
      continue
    }
    rows ??= new Map(original)
    const old = rows.get(key)
    const next = old ? reconcileCompletion(old, row) : { ...row, key }
    rows.delete(row.key)
    removed.push(row.key)
    if (next !== old) {
      rows.set(key, next)
      updates.set(key, next)
    }
  }
  return { rows: rows ?? original, removed, updates, pendingChats }
}
