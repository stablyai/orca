import { settledThreadKey } from './thread-keys'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import {
  indexedDbConnection,
  settledRequest,
  committedTransaction
} from '@/app-shell/storage/indexeddb-connection'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RelayedWslCopies } from '#shared/remote-runtime/relay/relayed-wsl-listed-copies'
import {
  choiceRevision,
  messageFields,
  snoozeAfterMessage,
  snoozeOf
} from './snooze/snooze-history'
import { isUntouchedOrcaOpenedChat } from '@/store/native-chat/orca-opened-chats'
import { isClientAuthoritativeAgentStatusPane } from '@/lib/agent-status/ownership/renderer-owned-agent-status-registry'
import { threadMessageIdentity } from '#shared/notifications/thread-snooze'
import { threadDoneAfterMs } from '#shared/threads/thread-inactivity'
import { threadTurn } from '#shared/threads/thread-record'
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
  /** A terminal tab without a reported conversation. Only explicit choices are saved. */
  tabOnly?: true
  /** The leaf that owns a tab choice until it commits under the reported session. */
  boundPane?: string
  pendingClose?: PendingClose
  deleted?: boolean
  archived?: boolean
  done?: boolean
  completionAt?: number
  /** The `completionAt` of a Done that inactivity made, and no person. */
  restedAt?: number
  turn?: number
  /** When a person last sent it a message; its host may not say. */
  sentAt?: number
  /** Links prompts observed locally to later host status updates. */
  promptId?: string
  promptAt?: number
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
  snoozedFault?: number | string
  /** Set on another computer: what already stood there, only its host knows, so news ends it from there. */
  snoozeFromHost?: boolean
  /** When a snooze ended by itself; kept until the user sees the thread. */
  wokeAt?: number
  key: string
  host: ExecutionHostId
  workspace: string
  agent: string
  title: string
  /** The title is only the sidebar's label for a chat without a name. */
  untitled?: boolean
  /** Orca opened this chat by itself and nobody has used it; the closed list leaves it out. */
  unused?: boolean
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

function threadActivity(thread: SidebarThread, entry?: AgentStatusEntry) {
  return {
    turn: threadTurn(entry),
    ...(entry?.mirroredSubmission ??
      threadMessageIdentity(
        entry,
        isClientAuthoritativeAgentStatusPane(thread.paneKey) &&
          entry?.mirroredEvidenceReceivedAt === undefined
          ? undefined
          : (entry?.updatedAt ?? thread.latestTimestamp)
      ))
  }
}

export const launchPaneKey = (tabId: string) => `launch-${tabId}`

/** A launched tab whose agent has not reported a turn. */
export const isLaunchRow = ({ tabPaneKey, paneKey, tab }: SidebarThread) =>
  (tabPaneKey ?? paneKey) === launchPaneKey(tab.id)

export function describe(thread: SidebarThread, reported: string | undefined): SavedThread | null {
  const { agentType: agent, worktree, tab } = thread
  const pane = thread.tabPaneKey ?? thread.paneKey
  const chat = chatPaneKeySessionId(pane)
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  const tabOnly = thread.plainTerminal || isLaunchRow(thread) || undefined
  if (!chat && !entry && !tabOnly) {
    return null
  }
  const provider = chat || tabOnly ? null : (entry?.providerSession?.id ?? reported ?? null)
  const host = getWorktreeExecutionHostId(worktree, thread.repo ?? undefined)
  const workspace = worktree.id
  const boundPane = thread.tabPaneKey ? thread.paneKey : undefined
  const key = settledThreadKey({ host, workspace, agent, chat, provider, pane, tabOnly, boundPane })
  const isBlank = thread.untitledChat && !tab.isPinned && !tab.color
  return {
    key,
    host,
    workspace,
    agent,
    chat,
    provider,
    cwd: entry?.providerSession?.cwd,
    pane,
    tabOnly,
    boundPane,
    // A shell title can include the current command. The open tab supplies its label.
    title: thread.plainTerminal ? '' : thread.paneTitle,
    untitled: thread.untitledChat || undefined,
    unused: (isBlank && !!chat && isUntouchedOrcaOpenedChat(chat)) || undefined,
    ...threadActivity(thread, entry),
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

/** A launched tab's row once it stands for the session it resumes. */
export function resumedRow(row: SavedThread, paneKey: string, session: string): SavedThread {
  const resumed = {
    ...row,
    provider: session,
    pane: paneKey,
    tabOnly: undefined,
    boundPane: undefined
  }
  return { ...resumed, key: settledThreadKey(resumed) }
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
  { key, host }: Pick<SavedThread, 'key' | 'host'>,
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

function deadline(
  row: SavedThread,
  protectedFromCompletion: boolean | undefined,
  doneAfterMs: number
) {
  return row.done || row.archived || protectedFromCompletion || row.at <= 0
    ? Infinity
    : Math.max(row.at, row.reopenedAt ?? 0, row.resumedAt ?? 0, row.snoozedUntil ?? 0) + doneAfterMs
}

export function completionDeadline(row: SavedThread, doneAfterMs: number) {
  return deadline(row, row.protectedFromCompletion, doneAfterMs)
}

/** What protects a thread ends with its pane, except a stop that is still unconfirmed. */
export function closedDeadline(row: SavedThread, doneAfterMs: number) {
  return deadline(row, !!row.pendingClose && row.protectedFromCompletion, doneAfterMs)
}

/** Done by inactivity. */
export function settled(row: SavedThread, completionAt: number): SavedThread {
  return { ...row, ...snoozeOf(), done: true, completionAt, restedAt: completionAt }
}

function settleInactive(row: SavedThread, now: number, doneAfterMs: number): SavedThread {
  const at = completionDeadline(row, doneAfterMs)
  return now < at ? row : settled(row, at)
}

function reconcileCompletion(row: SavedThread, other: SavedThread): SavedThread {
  const newerTurn =
    other.turn && other.turn > turnBoundary(row)
      ? other
      : row.turn && row.turn > turnBoundary(other)
        ? row
        : undefined
  if (!newerTurn && (row.deleted || other.deleted)) {
    return row.deleted ? row : { ...other, key: row.key }
  }
  const latest = newerTurn ?? (other.at > row.at ? other : row)
  const choice = newerTurn ?? ((other.completionAt ?? 0) > (row.completionAt ?? 0) ? other : row)
  // Done and Restore also cancel a snooze, even though they clear its revision.
  const snooze = choiceRevision(other) > choiceRevision(row) ? other : row
  const cancelled = choice.done || choice.archived || choice.deleted
  return {
    ...latest,
    ...snoozeAfterMessage(cancelled ? undefined : snooze, snooze === row ? other : row),
    pendingClose: newerTurn ? newerTurn.pendingClose : (row.pendingClose ?? other.pendingClose),
    key: row.key,
    turn: Math.max(row.turn ?? 0, other.turn ?? 0),
    unused: row.unused && other.unused,
    ...messageFields(latest, latest === row ? other : row),
    completionAt: choice.completionAt,
    restedAt: choice.restedAt,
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
    if (
      (saved.workspace !== row.workspace && saved.host !== row.host) ||
      saved.agent !== row.agent ||
      saved.deleted
    ) {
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
    choiceRevision(record) < choiceRevision(saved) &&
    (record.resumedAt ?? 0) <= at &&
    (saved.snoozeChangedAt !== undefined || Math.max(record.turn ?? 0, record.sentAt ?? 0) <= at)
  ) {
    // A title-only launch has no submission clock until the first hook arrives.
    const baseline = saved.tabOnly && saved.sentAt === undefined ? { ...saved, at } : saved
    next = {
      ...next,
      ...snoozeAfterMessage(baseline, record),
      done: saved.done,
      completionAt: at,
      restedAt: saved.restedAt,
      reopenedAt: saved.reopenedAt,
      archived: undefined
    }
  }
  // Rollback still owns the tab key until the choice's write has settled.
  return saving ? { ...next, key: saved.key, boundPane: record.pane } : next
}

/** What a merge can change; the saved object is kept while they all match. */
const MERGED_FIELDS = [
  'at',
  'workspace',
  'tabOnly',
  'boundPane',
  'title',
  'untitled',
  'unused',
  'pane',
  'provider',
  'cwd',
  'pendingClose',
  'agent',
  'done',
  'completionAt',
  'restedAt',
  'turn',
  'sentAt',
  'promptId',
  'promptAt',
  'promptInteractionId',
  'reopenedAt',
  'resumedAt',
  'snoozedUntil',
  'snoozeChangedAt',
  'snoozedOver',
  'snoozedPromptIds',
  'snoozedWorkers',
  'snoozedFault',
  'snoozeFromHost',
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
  stopSettled = false,
  doneAfterMs = threadDoneAfterMs(null)
): SavedThread {
  const prior =
    provisional && old && provisional !== old
      ? reconcileCompletion(old, provisional)
      : (old ?? provisional)
  const newTurn = !!prior && !!row.turn && row.turn > turnBoundary(prior)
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
  const next: SavedThread = {
    ...row,
    ...snoozeAfterMessage(prior, row),
    pendingClose,
    provider,
    cwd,
    title,
    untitled,
    // Once used, a chat stays used, even while its host has no status for it.
    unused: prior ? prior.unused && row.unused : row.unused,
    at,
    archived: undefined,
    done,
    completionAt,
    restedAt: prior?.restedAt,
    turn,
    ...messageFields(row, prior),
    reopenedAt
  }
  return settleInactive(
    old && MERGED_FIELDS.every((field) => old[field] === next[field]) ? old : next,
    now,
    doneAfterMs
  )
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
    const key = settledThreadKey(row)
    if (key === row.key) {
      continue
    }
    if (holding) {
      heldKeys.push(key)
      continue
    }
    rows ??= new Map(original)
    const old = rows.get(key)
    const reported = !row.tabOnly && row.boundPane ? { ...row, boundPane: undefined } : row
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
