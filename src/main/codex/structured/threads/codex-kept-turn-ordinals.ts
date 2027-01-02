import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'
import type { AgentJournalBoundedPayload } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { StructuredAgentSessionHistoryJournal } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import { jsonObject } from '#shared/json-stream/json-value-property'
import {
  codexNonMessageIdentity,
  type CodexThreadItem,
  codexTurnItemKey
} from '../items/codex-thread-item-identity'
import { codexChildMessageText } from '../background-work/codex-child-work-translation'
import type { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import { CODEX_COLLAB_AGENT_TOOL_CALL_ITEM_TYPE } from '../items/codex-collab-agent-tool-call'
import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'

/** A subagent spawn as the tracker observes it. */
export type KeptCodexSpawn = { threadId: string; turnId: string; item: CodexThreadItem }

/** Threads beside the chat's own whose turns the daemon carried (open or ended), after a crash too. */
export function keptCodexThreadIds(
  relay: Pick<NonNullable<CodexAppServerConnection['relay']>, 'openWork' | 'endedWork'> | undefined
): string[] {
  return [...(relay?.openWork()?.turn ?? []), ...(relay?.endedWork()?.turn ?? [])].flatMap(
    ([threadId]) => threadId ?? []
  )
}

/** Each thread's latest turn as Codex reported it at reattach. */
export type KeptCodexTurn = {
  threadId: string
  turnId: string
  status: string | null
  items: CodexThreadItem[]
  /** Codex's own times (seconds), when it reports them. */
  startedAt?: number | null
  completedAt?: number | null
  /** Codex's structured turn error when `status === 'failed'`. */
  error?: unknown
  /** Its commands still running, seeded into the translator under these rows. */
  running?: { itemId: string; identity: AgentJournalItemIdentity }[]
  /** A helper whose saved card already read settled: its end isn't restated (its times stand). */
  settledBefore?: boolean
}

/**
 * A kept command's row already shows its output up to the last ack; seeding its stream with that
 * text keeps it on view while the replay (which starts after it) and live output continue. A
 * truncated row's head can't be continued, so it waits for the command's own end.
 */
export async function seedKeptCodexCommandOutput(
  translator: Pick<CodexJournalTranslator, 'seedRunningOutput'>,
  journal: { reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'itemBody'> } | null,
  turns: readonly KeptCodexTurn[],
  /** Outputs read earlier (before a history import rewrote the rows), by row key. */
  saved?: ReadonlyMap<string, KeptCommandOutput>
): Promise<void> {
  for (const { threadId, running = [] } of journal ? turns : []) {
    for (const { itemId, identity } of running) {
      const key = agentJournalItemKey(identity)
      const output = saved?.has(key) ? saved.get(key) : await keptCommandOutput(journal!, key)
      if (output) {
        translator.seedRunningOutput(threadId, itemId, output)
      }
    }
  }
}

type KeptCommandOutput = AgentJournalBoundedPayload | undefined

async function keptCommandOutput(
  journal: { reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'itemBody'> },
  key: string
): Promise<KeptCommandOutput> {
  const body = await journal.reads.itemBody(key).catch(() => null)
  return body?.kind === 'tool-call' ? body.output : undefined
}

/** Saved output of the turns' running commands, by row key, as the journal holds it now. */
export async function keptCodexCommandOutputs(
  journal: { reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'itemBody'> } | null,
  turns: readonly KeptCodexTurn[]
): Promise<Map<string, KeptCommandOutput>> {
  const outputs = new Map<string, KeptCommandOutput>()
  for (const { running = [] } of journal ? turns : []) {
    for (const { identity } of running) {
      const key = agentJournalItemKey(identity)
      outputs.set(key, await keptCommandOutput(journal!, key))
    }
  }
  return outputs
}

/**
 * Commands the daemon carried open that Codex's history doesn't list as running (it can leave an
 * in-progress item out): their saved rows give back the command and output the replay continues.
 */
export async function seedCarriedKeptCodexCommands(
  translator: Pick<CodexJournalTranslator, 'seedRunningItems' | 'seedRunningOutput'>,
  journal: { reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'itemBody'> } | null,
  turns: readonly KeptCodexTurn[],
  open: readonly (readonly string[])[] = []
): Promise<void> {
  const seeded = new Set(
    turns.flatMap(({ threadId, running = [] }) =>
      running.map(({ itemId }) => `${threadId}\u0000${itemId}`)
    )
  )
  // A saved row's own key ([threadId, itemId, key]) when it came from a history import.
  for (const [threadId, itemId, savedKey] of journal ? open : []) {
    const turnId = turns.find((turn) => turn.threadId === threadId)?.turnId
    if (!threadId || !itemId || !turnId || seeded.has(`${threadId}\u0000${itemId}`)) {
      continue
    }
    // The live row wins; a history import's row only when no live one exists. Seeded once.
    const liveKey = agentJournalItemKey(codexNonMessageIdentity(threadId, turnId, itemId))
    const live = await journal!.reads.itemBody(liveKey).catch(() => null)
    const fromHistory = live?.kind !== 'tool-call' ? savedKey : undefined
    const body = fromHistory ? await journal!.reads.itemBody(fromHistory).catch(() => null) : live
    if (body?.kind !== 'tool-call') {
      continue
    }
    seeded.add(`${threadId}\u0000${itemId}`)
    const input = jsonObject(body.input) ?? {}
    const item = {
      type: 'commandExecution',
      id: itemId,
      status: 'inProgress',
      // History leaves out only a background command (one that outlives its turn): seeded as one,
      // the turn's end doesn't settle it.
      source: 'unifiedExecStartup',
      command: input.command ?? null,
      cwd: input.cwd ?? null
    }
    const identity = fromHistory ? (parseAgentJournalItemKey(fromHistory) ?? undefined) : undefined
    translator.seedRunningItems(threadId, turnId, [item], [identity])
    if (body.output) {
      translator.seedRunningOutput(threadId, itemId, body.output)
    }
  }
}

/**
 * Background commands and subagent turns that began before the reattach: the new session's tracker
 * never saw them start, so their rows would read "status unavailable". They are restated from the
 * same history, under the same task ids, without writing any chat row. `ended` ([threadId, itemId])
 * are commands that finished while no app was attached: restated as running, so the replayed end
 * settles their rows instead of leaving them running. `open` ([threadId, itemId]) are commands the
 * daemon carried still running: restated even when history no longer reports them running.
 */
export function restateKeptCodexBackgroundWork(
  tracker: Pick<CodexBackgroundTaskTracker, 'observe' | 'publishChildWork' | 'primaryThreadId'>,
  turns: readonly KeptCodexTurn[],
  ended: readonly (readonly string[])[] = [],
  open: readonly (readonly string[])[] = [],
  spawns: readonly KeptCodexSpawn[] = [],
  /** A helper whose newer run already went live (in the open's window) keeps that one current. */
  executions?: Pick<CodexSubagentExecutions, 'find'>
): void {
  if (turns.length === 0 && open.length === 0 && spawns.length === 0) {
    return
  }
  // Spawns announced before the reattach register their subagents, so Stop still reaches them.
  const announce = ({ threadId, turnId, item }: KeptCodexSpawn) =>
    tracker.observe({
      method: item.status === 'inProgress' ? 'item/started' : 'item/completed',
      threadId,
      params: { turnId, item }
    })
  spawns.forEach(announce)
  restateUnreturnedCommands(tracker, turns, open)
  const primaryTurn = turns.find(({ threadId }) => threadId === tracker.primaryThreadId)
  const endedHere = new Set(ended.map(([threadId, itemId]) => `${threadId}\u0000${itemId}`))
  const carriedHere = new Set(open.map(([threadId, itemId]) => `${threadId}\u0000${itemId}`))
  for (const turn of turns) {
    const { threadId, turnId, status, items } = turn
    const finished = status !== 'inProgress'
    const current = executions?.find(threadId)?.execution
    const superseded = current !== null && current !== undefined && current.turnId !== turnId
    // A helper's older run never takes back a card its newer live run already holds.
    if (!superseded) {
      restateTurnStart(tracker, turn, primaryTurn?.startedAt)
    }
    for (const item of items) {
      if (item.type === CODEX_COLLAB_AGENT_TOOL_CALL_ITEM_TYPE) {
        announce({ threadId, turnId, item })
      }
      const endedDetached = endedHere.has(`${threadId}\u0000${item.id}`)
      const carried = carriedHere.has(`${threadId}\u0000${item.id}`)
      // A command outlives its finished turn, superseded or not (one whose end the window drained
      // stays ended); a still-running superseded turn's may have ended unseen, so only carried ones.
      const live = item.status === 'inProgress' && (finished || !superseded)
      if (item.type === 'commandExecution' && (live || endedDetached || carried)) {
        const running = item.status === 'inProgress' ? item : { ...item, status: 'inProgress' }
        tracker.observe({ method: 'item/started', threadId, params: { turnId, item: running } })
      }
    }
    // A finished turn's live commands are its background work, as when the turn ended live.
    if (finished) {
      const ending = { id: turnId, status: status ?? 'inProgress' }
      tracker.observe({ method: 'turn/completed', threadId, params: { turn: ending } })
    }
  }
  tracker.publishChildWork()
}

/**
 * Carried commands from turns history didn't return (an earlier turn's) still read running; they
 * go first so the end of their thread's latest turn backgrounds them.
 */
function restateUnreturnedCommands(
  tracker: Pick<CodexBackgroundTaskTracker, 'observe'>,
  turns: readonly KeptCodexTurn[],
  open: readonly (readonly string[])[]
): void {
  const returned = new Set(
    turns.flatMap(({ threadId, items }) => items.map(({ id }) => `${threadId}\u0000${id}`))
  )
  for (const [threadId, itemId] of open) {
    if (threadId && itemId && !returned.has(`${threadId}\u0000${itemId}`)) {
      const item = { type: 'commandExecution', id: itemId, status: 'inProgress' }
      tracker.observe({ method: 'item/started', threadId, params: { item } })
    }
  }
}

/**
 * A running turn starts again. A child that finished during the chat's latest turn (while no app
 * was attached, say) is seen working first, so its end settles its row and card as a live end
 * does. One that finished earlier was retired with the turn it ran in and is left so.
 */
function restateTurnStart(
  tracker: Pick<CodexBackgroundTaskTracker, 'observe' | 'primaryThreadId'>,
  { threadId, turnId, status, items, completedAt, settledBefore }: KeptCodexTurn,
  chatTurnStartedAt: number | null | undefined
): void {
  const running = status === 'inProgress'
  const endedChild =
    !running &&
    threadId !== tracker.primaryThreadId &&
    !settledBefore &&
    endedLately(chatTurnStartedAt, completedAt)
  if (!running && !endedChild) {
    return
  }
  const started = { id: turnId, status: 'inProgress' }
  tracker.observe({ method: 'turn/started', threadId, params: { turn: started } })
  // Its final message too (only that: each one is a store write), so its end carries it.
  const final = endedChild ? items.findLast((item) => codexChildMessageText(item)) : undefined
  if (final) {
    tracker.observe({ method: 'item/completed', threadId, params: { turnId, item: final } })
  }
}

/** Ended at or after the chat's latest turn started; unknown times count as late. */
function endedLately(
  since: number | null | undefined,
  completedAt: number | null | undefined
): boolean {
  return typeof completedAt !== 'number' || typeof since !== 'number' || completedAt >= since
}

/**
 * A helper the reopen couldn't rebuild from history (past its budget, or its catch-up failed):
 * a turn of it that ended while no app was attached gets its end from the snapshot here, as a kept
 * agent's replay would give it, so its rows and card don't stay running.
 */
export function settleKeptCodexHelperTurns(
  translator: Pick<CodexJournalTranslator, 'handle' | 'flush'>,
  sessionId: string,
  primaryThreadId: string,
  turns: readonly KeptCodexTurn[]
): void {
  for (const { threadId, turnId, status, items, completedAt, error } of turns) {
    if (threadId === primaryThreadId || status === null || status === 'inProgress') {
      continue
    }
    const event = { type: 'notification', sessionId, threadId, helperSnapshot: true } as const
    const notify = (method: string, params: unknown) =>
      translator.handle({ ...event, method, params })
    notify('turn/started', { threadId, turn: { id: turnId, status: 'inProgress' } })
    // A background command still running was seeded as such; its end arrives live.
    for (const item of items.filter((entry) => entry.status !== 'inProgress')) {
      notify('item/completed', { threadId, turnId, item })
    }
    const ended = typeof completedAt === 'number' ? { completedAt } : {}
    const failed = error != null ? { error } : {}
    translator.handle({
      type: 'notification',
      sessionId,
      threadId,
      method: 'turn/completed',
      ...(typeof completedAt === 'number' ? { observedAt: completedAt * 1000 } : {}),
      params: { threadId, turn: { id: turnId, status, items: [], ...ended, ...failed } }
    })
  }
  translator.flush()
}

/** A history import's row: its `codexTurnItemKey` and identity. */
type CodexHistoryRow = { turnItemKey: string; identity: AgentJournalItemIdentity }

type CodexRowAddress = { threadId: string; itemId: string; history?: CodexHistoryRow }

/** The Codex thread and item a saved item row came from, read from its key. */
function codexRowAddress(key: string): CodexRowAddress | null {
  const identity = parseAgentJournalItemKey(key)
  const id = identity?.provider === 'orca' ? identity.clientMessageId : ''
  if (id.startsWith('codex-item:')) {
    const rest = id.slice('codex-item:'.length)
    const at = rest.indexOf(':')
    return at > 0 ? { threadId: rest.slice(0, at), itemId: rest.slice(at + 1) } : null
  }
  if (identity && id.startsWith('codex-history-item:')) {
    try {
      const parts: unknown = JSON.parse(id.slice('codex-history-item:'.length))
      if (!Array.isArray(parts) || typeof parts[1] !== 'string' || typeof parts[3] !== 'string') {
        return null
      }
      const turnId = typeof parts[2] === 'string' ? parts[2] : null
      const turnItemKey = codexTurnItemKey(parts[1], turnId, parts[3])
      return { threadId: parts[1], itemId: parts[3], history: { turnItemKey, identity } }
    } catch {
      return null
    }
  }
  return null
}

/**
 * What a shared server's chat saved as still running, since a shared server carries no open work:
 * helper threads with a running row (one may have ended while no app was attached, so its latest
 * turn is read from Codex), running commands ([threadId, itemId]), whose saved output the live
 * stream continues (Codex's history can leave a running command out), and running tool rows only
 * history import wrote, by `codexTurnItemKey`, which the live end then finishes in place.
 */
export async function savedRunningCodexRows(
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'visitItems'> | undefined,
  primaryThreadId: string
): Promise<{
  helpers: string[]
  commands: string[][]
  running: ReadonlySet<string>
  historyRows: Map<string, AgentJournalItemIdentity>
}> {
  const helpers = new Set<string>()
  const commands: string[][] = []
  const history: [at: string, CodexHistoryRow][] = []
  const live = new Set<string>()
  await reads?.visitItems({ kinds: ['tool-call'], running: true }, (key, _sequence, body) => {
    const address = body.kind === 'tool-call' && body.state === 'running' && codexRowAddress(key)
    if (!address) {
      return
    }
    const { threadId, itemId } = address
    if (threadId !== primaryThreadId) {
      helpers.add(threadId)
    }
    const at = `${threadId}\u0000${itemId}`
    if (address.history) {
      history.push([at, address.history])
    } else {
      live.add(at)
    }
    if (body.kind === 'tool-call' && Object.hasOwn(jsonObject(body.input) ?? {}, 'command')) {
      commands.push([threadId, itemId, key])
    }
  })
  // A tool with a live row streams there; only a history-only one keeps its imported row.
  const historyRows = new Map<string, AgentJournalItemIdentity>(
    history
      .filter(([at]) => !live.has(at))
      .map(([, { turnItemKey, identity }]) => [turnItemKey, identity])
  )
  history.forEach(([at]) => live.add(at))
  return { helpers: [...helpers], commands, historyRows, running: live }
}

/** The saved running commands still open: on a thread Codex just read (an older row it can't
 *  vouch for isn't restated as running), and not reported ended there. */
export function openSavedCodexCommands(
  turns: readonly KeptCodexTurn[],
  commands: readonly string[][]
): string[][] {
  const read = new Set(turns.map(({ threadId }) => threadId))
  const ended = new Set(
    turns.flatMap(({ threadId, items }) =>
      items.flatMap((item) => (item.status === 'inProgress' ? [] : [`${threadId}\u0000${item.id}`]))
    )
  )
  return commands.filter(
    ([threadId, itemId]) => read.has(threadId ?? '') && !ended.has(`${threadId}\u0000${itemId}`)
  )
}
