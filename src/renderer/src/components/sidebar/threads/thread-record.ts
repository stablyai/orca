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
import { threadPromptDigest } from '#shared/notifications/thread-snooze'
import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'

export type PendingClose = { revision?: number } & (
  | { kind: 'chat'; tabId?: string }
  | { kind: 'terminal'; handle: string; ptyId: string; incarnationId?: string | null; pane: string }
)

export type WorkerRequests = {
  pane: string
  dispatch: string
  input?: number
  approval?: number
  /** Absent until the pane arrives. An observed working pane has an empty list. */
  prompts?: readonly string[]
}
export type SavedThread = {
  pendingClose?: PendingClose
  deleted?: boolean
  archived?: boolean
  done?: boolean
  completionAt?: number
  turn?: number
  /** When a person last sent it a message; its host may not say. */
  sentAt?: number
  /** Only hosts without submission clocks need a prompt identity. */
  promptId?: string
  promptInteractionId?: string
  reopenedAt?: number
  /** When its idle CLI last reopened the session; a resume opens no turn. */
  resumedAt?: number
  protectedFromCompletion?: boolean
  /** Hidden until then. Removed on waking. */
  snoozedUntil?: number
  /** When the user or a wake last changed the snooze. */
  snoozeChangedAt?: number
  /** Questions and faults already present when snoozed must not wake it. */
  snoozedOver?: number
  snoozedPromptIds?: readonly string[]
  snoozedWorkers?: readonly WorkerRequests[]
  snoozedFault?: number
  /** When a snooze ended by itself; kept until the user sees the thread. */
  wokeAt?: number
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
  waitingWorkerRequests?: readonly WorkerRequests[]
  saved?: SavedThread
  untitledChat?: boolean
  /** The pane has no name for its resumed session yet; a saved one is better. */
  standInTitle?: boolean
  /** A terminal with no agent: listed, never recorded. */
  plainTerminal?: true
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

function messageIdentity(entry: SidebarThread['currentAgentEntry'] | undefined) {
  const sentAt = entry?.personSentAt
  const prompt =
    sentAt === undefined && !entry?.commandOnly && !entry?.restoredUnconfirmed
      ? entry?.prompt?.trim()
      : undefined
  return {
    sentAt,
    promptId: prompt ? threadPromptDigest(prompt) : undefined,
    promptInteractionId:
      prompt && entry?.promptInteractionKey
        ? threadPromptDigest(entry.promptInteractionKey)
        : undefined
  }
}

export function describe(thread: SidebarThread, reported: string | undefined): SavedThread | null {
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
        ? ((entry.mainAgent?.state === 'working' ? entry.mainAgent.stateStartedAt : undefined) ??
          entry.stateStartedAt)
        : undefined),
    ...messageIdentity(entry),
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

export type DirectHosts = RelayedWslCopies['directHostByRelayedHost']

/** The key the same thread has through the other route to a server that is reached two ways. */
export function otherRouteKey(
  { key, host }: Pick<SavedThread, 'key' | 'host'>,
  directHosts: DirectHosts
): string | undefined {
  const other = directHosts.get(host) ?? [...directHosts].find(([, direct]) => direct === host)?.[0]
  return other && key.replace(JSON.stringify(host), () => JSON.stringify(other))
}

/** The key without its host, so both routes to one server give the same. */
export function routelessKey({ key, host }: SavedThread): string {
  return key.replace(JSON.stringify(host), '')
}

const WEEK = 7 * 24 * 60 * 60 * 1000

function deadline(row: SavedThread, protectedFromCompletion: boolean | undefined) {
  return row.done || row.archived || protectedFromCompletion || row.at <= 0
    ? Infinity
    : Math.max(row.at, row.reopenedAt ?? 0, row.snoozedUntil ?? 0) + WEEK
}

export function completionDeadline(row: SavedThread) {
  return deadline(row, row.protectedFromCompletion)
}

/** What protects a thread ends with its pane, except a stop that is still unconfirmed. */
export function closedDeadline(row: SavedThread) {
  return deadline(row, !!row.pendingClose && row.protectedFromCompletion)
}

export function settleInactive(row: SavedThread, now: number): SavedThread {
  if (now < completionDeadline(row)) {
    return row
  }
  return { ...row, ...snoozeOf(), done: true, completionAt: now }
}

export type SnoozeFields = Pick<
  SavedThread,
  | 'snoozedUntil'
  | 'snoozeChangedAt'
  | 'snoozedOver'
  | 'snoozedPromptIds'
  | 'snoozedWorkers'
  | 'snoozedFault'
  | 'wokeAt'
>

export function snoozeOf(row?: SnoozeFields): SnoozeFields {
  return {
    snoozedUntil: row?.snoozedUntil,
    snoozeChangedAt: row?.snoozeChangedAt,
    snoozedOver: row?.snoozedOver,
    snoozedPromptIds: row?.snoozedPromptIds,
    snoozedWorkers: row?.snoozedWorkers,
    snoozedFault: row?.snoozedFault,
    wokeAt: row?.wokeAt
  }
}

export function nextSnoozeRevision(record: SavedThread): number {
  return Math.max(Date.now(), (record.snoozeChangedAt ?? 0) + 1)
}

function currentPrompt(row: SavedThread, prior: SavedThread): boolean {
  return row.at > prior.at || (row.at === prior.at && (!row.turn || row.turn >= (prior.turn ?? 0)))
}

// A message can join an existing turn while the same session has two history keys.
export function hasNewMessage(row: SavedThread, prior: SavedThread): boolean {
  if ((row.sentAt ?? 0) > (prior.sentAt ?? prior.at)) {
    return true
  }
  if (!row.promptId || !prior.promptId || !currentPrompt(row, prior)) {
    return false
  }
  return (
    row.promptId !== prior.promptId ||
    !!(
      row.promptInteractionId &&
      prior.promptInteractionId &&
      row.promptInteractionId !== prior.promptInteractionId
    )
  )
}

function messageFields(row: SavedThread, prior?: SavedThread) {
  const sentAt = row.sentAt === undefined ? prior?.sentAt : Math.max(row.sentAt, prior?.sentAt ?? 0)
  // Replays can omit the interaction key or carry a prompt older than the saved row.
  const latest =
    prior && (!currentPrompt(row, prior) || (!row.promptId && row.sentAt === undefined))
      ? prior
      : row
  const promptId = latest.promptId
  const promptInteractionId =
    latest.promptInteractionId ??
    (promptId === prior?.promptId ? prior?.promptInteractionId : undefined)
  return { sentAt, promptId, promptInteractionId }
}

function reconcileCompletion(row: SavedThread, other: SavedThread): SavedThread {
  const newerTurn =
    other.turn && other.turn > (row.turn || row.at)
      ? other
      : row.turn && row.turn > (other.turn || other.at)
        ? row
        : undefined
  if (!newerTurn && (row.deleted || other.deleted)) {
    return row.deleted ? row : { ...other, key: row.key }
  }
  const latest = newerTurn ?? (other.at > row.at ? other : row)
  const choice = newerTurn ?? ((other.completionAt ?? 0) > (row.completionAt ?? 0) ? other : row)
  // Done and Restore also cancel a snooze, even though they clear its revision.
  const revision = (record: SavedThread) =>
    Math.max(record.completionAt ?? 0, record.snoozeChangedAt ?? 0)
  const snooze = revision(other) > revision(row) ? other : row
  const cancelled =
    choice.done ||
    choice.archived ||
    choice.deleted ||
    hasNewMessage(snooze === row ? other : row, snooze)
  return {
    ...latest,
    ...snoozeOf(cancelled ? undefined : snooze),
    pendingClose: newerTurn ? newerTurn.pendingClose : (row.pendingClose ?? other.pendingClose),
    key: row.key,
    turn: Math.max(row.turn ?? 0, other.turn ?? 0),
    ...messageFields(latest, latest === row ? other : row),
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

/** What a merge can change; the saved object is kept while they all match. */
const MERGED_FIELDS = [
  'at',
  'title',
  'untitled',
  'pane',
  'provider',
  'cwd',
  'pendingClose',
  'agent',
  'done',
  'completionAt',
  'turn',
  'sentAt',
  'promptId',
  'promptInteractionId',
  'reopenedAt',
  'resumedAt',
  'snoozedUntil',
  'snoozeChangedAt',
  'snoozedOver',
  'snoozedPromptIds',
  'snoozedWorkers',
  'snoozedFault',
  'wokeAt',
  'protectedFromCompletion'
] as const satisfies readonly (keyof SavedThread)[]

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
  // An agent that wakes itself for background work stays snoozed; a message to it does not.
  const messaged = prior && hasNewMessage(row, prior)
  const next: SavedThread = {
    ...row,
    ...snoozeOf(messaged ? undefined : prior),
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
    ...messageFields(row, prior),
    reopenedAt
  }
  return settleInactive(
    old && MERGED_FIELDS.every((field) => old[field] === next[field]) ? old : next,
    now
  )
}

export function providerThreadKey(row: SavedThread): string {
  return JSON.stringify([row.host, row.workspace, 'terminal', row.agent, row.provider])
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
    const key = providerThreadKey(row)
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
