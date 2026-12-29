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
import type { RelayedWslCopies } from '../../../../../shared/remote-runtime/relay/relayed-wsl-listed-copies'
import { isAgentStatusHeldOpenByChildWork } from '../../../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'

export type PendingClose = { revision?: number } & (
  | { kind: 'chat'; tabId?: string }
  | { kind: 'terminal'; handle: string; ptyId: string; incarnationId?: string | null; pane: string }
)

export type SavedThread = {
  /** A terminal tab without a reported conversation. Only explicit choices are saved. */
  tabOnly?: true
  /** The leaf that owns a tab choice until it commits under the reported session. */
  boundPane?: string
  pendingClose?: PendingClose
  deleted?: boolean
  archived?: boolean
  done?: boolean
  completionAt?: number
  turn?: number
  /** When a person last sent it a message; its host may not say. */
  sentAt?: number
  reopenedAt?: number
  /** When its idle CLI last reopened the session; a resume opens no turn. */
  resumedAt?: number
  protectedFromCompletion?: boolean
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
  waitingWorkers?: readonly AgentPaneThread[]
  saved?: SavedThread
  untitledChat?: boolean
  /** The pane has no name for its resumed session yet; a saved one is better. */
  standInTitle?: boolean
  /** An ordinary terminal tab, with no agent to close or reopen. */
  plainTerminal?: true
  /** A title-only agent uses its real pane on the card and the tab's identity for history. */
  tabPaneKey?: string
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

export function describe(thread: SidebarThread, reported: string | undefined): SavedThread | null {
  const { agentType: agent, worktree, tab } = thread
  const pane = thread.tabPaneKey ?? thread.paneKey
  const chat = chatPaneKeySessionId(pane)
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  const tabOnly = thread.plainTerminal || pane === `launch-${tab.id}`
  if (!chat && !entry && !tabOnly) {
    return null
  }
  const provider = chat || tabOnly ? null : (entry?.providerSession?.id ?? reported ?? null)
  const host = getWorktreeExecutionHostId(worktree, thread.repo ?? undefined)
  const workspace = worktree.id
  const key = JSON.stringify([
    host,
    workspace,
    ...(chat ? ['chat', chat] : ['terminal', agent, provider ?? pane]),
    ...(thread.plainTerminal && thread.tabPaneKey ? [thread.paneKey] : [])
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
    tabOnly: tabOnly || undefined,
    boundPane: thread.tabPaneKey ? thread.paneKey : undefined,
    // A shell title can include the current command. The open tab supplies its label.
    title: thread.plainTerminal ? '' : thread.paneTitle,
    untitled: thread.untitledChat || undefined,
    turn:
      entry?.turnStartedAt ??
      // A conversation command or background child work keeps the row working without a request turn.
      (entry?.state === 'working' && !entry.commandOnly && !isAgentStatusHeldOpenByChildWork(entry)
        ? entry.stateStartedAt
        : undefined),
    sentAt: entry?.personSentAt,
    resumedAt: entry?.hasEarlierTurns ? entry.mainAgent?.stateStartedAt : undefined,
    protectedFromCompletion: Boolean(
      thread.currentAgentState ||
      thread.unread ||
      !entry ||
      ['working', 'blocked', 'waiting'].includes(entry.state)
    ),

    at: thread.latestTimestamp || tab.createdAt
  }
}

export function tabRecord(row: SavedThread, saved: SavedThread | undefined): SavedThread | null {
  // Leave an unbound stop in history. Its retry must use the saved handle, never a sibling's pane.
  if (saved?.pendingClose?.kind === 'terminal') {
    return saved.at === row.at && saved.pendingClose.pane === row.boundPane ? saved : null
  }
  if (!saved || saved.at !== row.at || saved.pane !== row.pane) {
    return row
  }
  if (saved.boundPane === row.boundPane) {
    return saved
  }
  // A launch can lose its reservation or title while the same tab stays open.
  if (!row.pane.startsWith('launch-') || (saved.boundPane && row.boundPane)) {
    return row
  }
  return row.boundPane ? { ...saved, boundPane: row.boundPane } : saved
}

export type DirectHosts = RelayedWslCopies['directHostByRelayedHost']

/** The key the same thread has through the other route to a server that is reached two ways. */
export function otherRouteKey(
  { key, host }: SavedThread,
  directHosts: DirectHosts
): string | undefined {
  const other = directHosts.get(host) ?? [...directHosts].find(([, direct]) => direct === host)?.[0]
  return other && key.replace(JSON.stringify(host), () => JSON.stringify(other))
}

function ownsTabChoice(row: SavedThread, choice: SavedThread) {
  return !row.chat && choice.boundPane === row.pane && choice.agent === row.agent
}

// Before the first turn clock arrives, activity can predate the user's choice.
function turnBoundary(row: SavedThread) {
  return row.turn || (!row.deleted && row.completionAt) || row.at
}

/** A provider ID, a turn clock or a direct route can arrive after the choice is saved. */
export function matchesDoneChoice(row: SavedThread, choice: SavedThread, other?: string) {
  if (!row.done || row.pendingClose || row.deleted || row.completionAt !== choice.completionAt) {
    return false
  }
  if (choice.tabOnly && !row.tabOnly) {
    const original = JSON.stringify([
      row.host,
      row.workspace,
      'terminal',
      choice.agent,
      choice.pane,
      ...(choice.pane.startsWith('shell-') ? [row.pane] : [])
    ])
    return ownsTabChoice(row, choice) && (original === choice.key || original === other)
  }
  if (
    row.boundPane !== choice.boundPane ||
    (row.tabOnly && row.at !== choice.at) ||
    (row.turn !== choice.turn && (choice.turn || (row.turn ?? 0) > turnBoundary(choice)))
  ) {
    return false
  }
  if (row.key === choice.key || row.key === other) {
    return true
  }
  if (choice.tabOnly || choice.chat || choice.provider || !row.provider) {
    return false
  }
  const provisional = JSON.stringify([row.host, row.workspace, 'terminal', row.agent, row.pane])
  return provisional === choice.key || provisional === other
}

/** The key without its host, so both routes to one server give the same. */
export function routelessKey({ key, host }: SavedThread): string {
  return key.replace(JSON.stringify(host), '')
}

const keyWorkspace = ({ key }: SavedThread): unknown => JSON.parse(key)[1]

/** The record an open pane had in the workspace its tab was moved from: pane IDs are never reused. */
export function movedRecordLookup(
  saved: ReadonlyMap<string, SavedThread>,
  recent: ReadonlyMap<string, SavedThread>
): (row: SavedThread) => SavedThread | undefined {
  let byPane: Map<string, SavedThread[]> | undefined
  return (row) => {
    byPane ??= Map.groupBy(new Map([...saved, ...recent]).values(), ({ pane }) => pane)
    return byPane
      .get(row.pane)
      ?.findLast(
        (old) =>
          old.host === row.host &&
          old.agent === row.agent &&
          (!old.provider || !row.provider || old.provider === row.provider) &&
          keyWorkspace(old) !== row.workspace
      )
  }
}

const paneTabId = ({ pane }: SavedThread): string =>
  pane.startsWith('shell-') || pane.startsWith('launch-')
    ? pane.slice(pane.indexOf('-') + 1)
    : pane.slice(0, pane.lastIndexOf(':'))

/** Records of tabs sent to a workspace another window shows, by the key each had here. */
export function sentRecords(
  saved: ReadonlyMap<string, SavedThread>,
  recent: ReadonlyMap<string, SavedThread>,
  sentTabs: ReadonlyMap<string, string>
): Map<string, SavedThread> {
  const records = new Map<string, SavedThread>()
  for (const row of sentTabs.size > 0 ? new Map([...saved, ...recent]).values() : []) {
    const workspace = sentTabs.get(paneTabId(row))
    const key: unknown[] = JSON.parse(row.key)
    if (workspace !== undefined && key[1] !== workspace) {
      records.set(row.key, { ...row, workspace, key: JSON.stringify(key.with(1, workspace)) })
    }
  }
  return records
}

const WEEK = 7 * 24 * 60 * 60 * 1000

export function completionDeadline(row: SavedThread) {
  return row.done || row.archived || row.protectedFromCompletion || row.at <= 0
    ? Infinity
    : Math.max(row.at, row.reopenedAt ?? 0) + WEEK
}

/** What protects a thread ends with its pane, except a stop that is still unconfirmed. */
export function closedDeadline(row: SavedThread) {
  return completionDeadline(row.pendingClose ? row : { ...row, protectedFromCompletion: false })
}

export function settleInactive(row: SavedThread, now: number): SavedThread {
  if (now < completionDeadline(row)) {
    return row
  }
  return { ...row, done: true, completionAt: now }
}

// Only automatic refreshes inherit a projected Done. A manual choice creates a new record.
const projectedDone = new WeakMap<SavedThread, object>()
export function inheritProjectedDone(row: SavedThread, next: SavedThread) {
  const choice = projectedDone.get(row) ?? {}
  projectedDone.set(row, choice)
  projectedDone.set(next, choice)
}

// A Retry may outlive the Done choice, and a successful open may already have moved it to a live pane.
export function completedPaneForReopen(
  expected: SavedThread,
  opened: ReadonlyMap<string, SavedThread>,
  closed: ReadonlyMap<string, SavedThread>
) {
  const choice = projectedDone.get(expected)
  const matches = (row: SavedThread) =>
    row.key === expected.key &&
    !row.deleted &&
    !row.pendingClose &&
    (choice
      ? projectedDone.get(row) === choice
      : (row.done || row.archived) && row.completionAt === expected.completionAt) &&
    row.reopenedAt === expected.reopenedAt &&
    (row.turn ?? 0) === (expected.turn ?? 0)
  const key = `history:${expected.key}`
  const saved = closed.get(key)
  if (saved) {
    return matches(saved) ? key : undefined
  }
  for (const [paneKey, row] of opened) {
    if (matches(row)) {
      return paneKey
    }
  }
  return undefined
}

const laterSend = (row: SavedThread, other: SavedThread | undefined): number | undefined =>
  Math.max(row.sentAt ?? 0, other?.sentAt ?? 0) || undefined

function reconcileCompletion(row: SavedThread, other: SavedThread): SavedThread {
  if (other.turn && other.turn > turnBoundary(row)) {
    return { ...other, key: row.key }
  }
  if (row.turn && row.turn > turnBoundary(other)) {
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
    sentAt: laterSend(row, other),
    completionAt: choice.completionAt,
    done: choice.done,
    archived: choice.archived,
    reopenedAt: choice.reopenedAt
  }
}

export function launchForPane(
  row: SavedThread,
  tab: Pick<SidebarThread['tab'], 'id' | 'createdAt'>,
  candidates: readonly SavedThread[] | undefined,
  directHosts?: DirectHosts,
  liveKeys?: ReadonlySet<string | undefined>
) {
  if (!candidates || row.chat) {
    return undefined
  }
  let choice: SavedThread | undefined
  for (const saved of candidates) {
    if (saved.workspace !== row.workspace || saved.agent !== row.agent || saved.deleted) {
      continue
    }
    if (saved.pendingClose) {
      if (
        saved.host === row.host &&
        saved.pane === `launch-${tab.id}` &&
        saved.at === tab.createdAt &&
        saved.pendingClose.kind === 'terminal' &&
        saved.pendingClose.pane === row.pane
      ) {
        return saved
      }
      continue
    }
    if (
      saved.host !== row.host &&
      (liveKeys?.has(saved.key) ||
        (directHosts?.get(saved.host) !== row.host && directHosts?.get(row.host) !== saved.host))
    ) {
      continue
    }
    if (saved.boundPane !== row.pane || (saved.completionAt ?? 0) <= (choice?.completionAt ?? 0)) {
      continue
    }
    if (saved.tabOnly) {
      if (
        saved.at !== tab.createdAt ||
        (saved.pane !== `shell-${tab.id}` && saved.pane !== `launch-${tab.id}`)
      ) {
        continue
      }
    } else if (saved.provider && row.provider && saved.provider !== row.provider) {
      continue
    }
    choice = saved
  }
  return choice
}

/** Keep the reported session's title, identity and clock when a launch gets its first status. */
export function transferTabChoice(
  record: SavedThread,
  saved: SavedThread,
  saving: boolean
): SavedThread {
  let next = saved.pendingClose ? { ...record, pendingClose: saved.pendingClose } : record
  const at = saved.completionAt
  if (
    at &&
    ownsTabChoice(record, saved) &&
    (record.completionAt ?? 0) < at &&
    (record.turn ?? 0) <= at &&
    (record.sentAt ?? 0) <= at &&
    (record.resumedAt ?? 0) <= at
  ) {
    next = {
      ...next,
      done: saved.done,
      completionAt: at,
      reopenedAt: saved.reopenedAt,
      archived: undefined
    }
  }
  // Rollback still owns the tab key until the choice's write has settled.
  return saving ? { ...next, key: saved.key, boundPane: record.pane } : next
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
  const newTurn = !!prior && !!row.turn && row.turn > turnBoundary(prior)
  const pendingClose = newTurn || stopSettled ? undefined : prior?.pendingClose
  const turn = Math.max(row.turn ?? 0, prior?.turn ?? 0)
  const sentAt = laterSend(row, prior)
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
    old.sentAt === sentAt &&
    old.reopenedAt === reopenedAt &&
    old.resumedAt === row.resumedAt &&
    old.protectedFromCompletion === row.protectedFromCompletion
  ) {
    return settleInactive(old, now)
  }
  const next = settleInactive(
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
      sentAt,
      reopenedAt
    },
    now
  )
  if (prior && !newTurn && projectedDone.has(prior)) {
    inheritProjectedDone(prior, next)
  }
  return next
}

// A pane can disappear while its provider ID and Done write are both settling.
export function migrateThreadKeys(original: Map<string, SavedThread>, saving: ReadonlySet<string>) {
  let rows: Map<string, SavedThread> | undefined
  const removed: string[] = []
  const updates = new Map<string, SavedThread>()
  const pendingChats: SavedThread[] = []
  const tabChoices = new Map<string, SavedThread[]>()
  const heldKeys: string[] = []
  for (const row of original.values()) {
    if (row.pendingClose?.kind === 'chat') {
      pendingChats.push(row)
    }
    const pane =
      row.pendingClose?.kind === 'terminal' && row.pane.startsWith('launch-')
        ? row.pendingClose.pane
        : row.boundPane
    const holding = saving.has(row.key)
    if (pane && (row.tabOnly || holding || row.pendingClose)) {
      const choices = tabChoices.get(pane)
      if (choices) {
        choices.push(row)
      } else {
        tabChoices.set(pane, [row])
      }
    }
    if (row.tabOnly || (!row.provider && !row.boundPane)) {
      continue
    }
    const key = JSON.stringify([
      row.host,
      row.workspace,
      'terminal',
      row.agent,
      row.provider ?? row.pane
    ])
    if (key === row.key) {
      continue
    }
    if (holding) {
      heldKeys.push(key)
      continue
    }
    rows ??= new Map(original)
    const old = rows.get(key)
    const reported = row.boundPane ? { ...row, boundPane: undefined } : row
    const next = old ? reconcileCompletion(old, reported) : { ...reported, key }
    rows.delete(row.key)
    removed.push(row.key)
    if (next !== old) {
      rows.set(key, next)
      updates.set(key, next)
    }
  }
  return { rows: rows ?? original, removed, updates, pendingChats, tabChoices, heldKeys }
}
