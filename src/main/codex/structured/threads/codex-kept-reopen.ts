import type * as helperRows from '../../history/journal-views/codex-history-helper-import'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'
import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { digestPayload } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { StructuredAgentSessionHistoryJournal } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import { codexTerminalRowIdentity } from '../journal/codex-frame-row-write'
import { codexMcpElicitationRelayFence } from '../prompts/codex-prompt-registry-bounds'
import { openKeptCodexState, readKeptThread, type KeptCodexSnapshot } from './codex-kept-snapshot'
import { readBounded } from './codex-kept-loaded-threads'
import * as seeding from './codex-kept-turn-seeding'
import { rebuildKeptCodexHelpers, type CodexHelperCatchUp } from './codex-kept-helper-rebuild'
import {
  keptCodexCommandOutputs,
  seedCarriedKeptCodexCommands,
  seedKeptCodexCommandOutput,
  type KeptCodexSpawn,
  type KeptCodexTurn
} from './codex-kept-turn-ordinals'

/** What the chat's own catch-up saw of its helpers, for their rebuild. */
export type KeptCodexHelperLeads = {
  spawned: Map<string, KeptCodexSpawn>
  working: ReadonlyMap<string, string | null>
  queued?: string[][]
  runs?: ReadonlyMap<string, string>
  /** The chat ever ran a subagent: loaded threads may hold one nothing else names. */
  hadHelpers?: boolean
  /** Subagents whose saved card already read settled: their ends aren't restated. */
  settled?: ReadonlySet<string>
  /** Every turn the chat's own history lists, and when each started (seconds). */
  turnIds?: readonly string[]
  turnStarts?: ReadonlyMap<string, number>
}

/**
 * A kept run's state at reopen: the agent's own snapshot, then (a shared server's run) each helper
 * rebuilt from Codex's history as the chat's thread was, its live frames claimed for the chat.
 * The snapshot's spawns are replaced by the rebuild's, which name each helper's real parent.
 */
export async function reopenKeptCodexState(input: {
  connection: Pick<CodexAppServerConnection, 'request' | 'relay'>
  translator: CodexJournalTranslator
  sessionId: string
  threadId: string
  journal: Pick<StructuredAgentSessionHistoryJournal, 'reads'> | null
  timeoutMs: number
  signal?: AbortSignal
  /** Present for a run rebuilt from Codex: its helpers are rebuilt too. */
  helpers?: {
    leads: KeptCodexHelperLeads
    executions?: CodexSubagentExecutions
    catchUp: CodexHelperCatchUp
  }
  onError: (threadId: string, error: unknown) => void
}): Promise<KeptCodexSnapshot> {
  const { helpers } = input
  const { runningTools, ...kept } = await openKeptCodexState({
    ...input,
    chatKey: input.sessionId,
    helpersLater: helpers !== undefined,
    ...(helpers?.leads.settled
      ? { savedHelpers: new Set([...helpers.leads.working.keys(), ...helpers.leads.settled]) }
      : {})
  })
  if (input.connection.relay?.relayId && input.journal && !input.signal?.aborted) {
    await healLegacyKeptCodexMcpElicitations({
      relayId: input.connection.relay.relayId,
      journal: input.journal,
      translator: input.translator,
      ...(input.signal ? { signal: input.signal } : {}),
      onError: (error) => input.onError(input.threadId, error)
    })
  }
  if (!helpers || input.signal?.aborted) {
    return kept
  }
  const restored = new Map<string, helperRows.RestoredHelperReplies>()
  // Read before the import rewrites rows: live output continues what was saved, as on a replay.
  const before = await keptCodexCommandOutputs(
    input.journal,
    kept.turns.filter(({ threadId }) => threadId !== input.threadId)
  )
  const read = new Map<string, KeptCodexTurn | undefined>(kept.turns.map((t) => [t.threadId, t]))
  const latest = async (id: string, timeoutMs: number) => {
    if (!read.has(id) && timeoutMs > 0) {
      let failed = false
      const onError: typeof input.onError = (...args) => {
        failed = true
        input.onError(...args)
      }
      const request = { ...input, threadIds: [id], timeoutMs, onError }
      const [turn] = await readKeptCodexHelperTurns(request)
      if (turn || !failed) {
        read.set(id, turn)
      }
    }
    return read.get(id)
  }
  const commandOrders = new Map<string, ReadonlyMap<string, number> | undefined>()
  const coalesced = new Map<string, helperRows.CombinedHelper>()
  const recovery = await rebuildKeptCodexHelpers({
    ...input,
    primaryThreadId: input.threadId,
    spawned: helpers.leads.spawned,
    followed: kept.spawns,
    working: helpers.leads.working,
    queued: helpers.leads.queued,
    hadHelpers: helpers.leads.hadHelpers === true,
    ...(helpers.leads.turnIds ? { primaryTurnIds: helpers.leads.turnIds } : {}),
    ...(helpers.leads.turnStarts ? { primaryTurnStarts: helpers.leads.turnStarts } : {}),
    ...(helpers.executions ? { executions: helpers.executions } : {}),
    catchUp: (id, helper, ...args) => {
      helper.latest = (ms) => latest(id, ms)
      helper.onReusedCommand = (order, imported) => {
        commandOrders.set(id, order)
        if (imported) {
          coalesced.set(id, imported)
        }
      }
      helper.onReplyOrder = (order) => restored.set(id, order)
      return helpers.catchUp(id, helper, ...args)
    }
  })
  const { helpers: rebuilt, spawns } = recovery
  const turns = await readKeptCodexHelperTurns({
    ...input,
    threadIds: rebuilt.filter((threadId) => !read.has(threadId))
  })
  // Seeded from the rows the rebuild just repaired, so live output continues what Codex had.
  // A snapshot may predate a commit whose acknowledgement timed out.
  const available = [...read.values(), ...turns].filter((turn) => turn !== undefined)
  const all = available.filter(({ threadId, turnId }) => {
    const order = commandOrders.get(threadId)
    return !order || (order.get(turnId) ?? Infinity) >= order.size - 1
  })
  commandOrders.clear()
  const { translator, signal } = input
  for (const turn of all.filter(({ threadId }) => threadId !== input.threadId)) {
    const order = seeding.restoredRepliesFor(turn, restored, coalesced)
    if (order) {
      await seeding.seedKeptReplies(translator, turn, order, signal).catch((error: unknown) => {
        if (!signal?.aborted) {
          input.onError(turn.threadId, error)
        }
      })
    }
  }
  // A newer turn can supersede the snapshot while an unrelated command is still streaming.
  const streams = available.filter(({ threadId }) => threadId !== input.threadId)
  await seedKeptCodexCommandOutput(input.translator, input.journal, streams, before)
  const open = kept.open ? await stillRunning(input.journal, kept.open) : undefined
  await seedCarriedKeptCodexCommands(
    input.translator,
    input.journal,
    available,
    open?.filter(([threadId]) => threadId !== input.threadId)
  )
  const reads = signal?.aborted ? undefined : input.journal?.reads
  const { confirmed, current } = await seeding.verifyTurns(reads, all, recovery, helpers.leads.runs)
  const missingPrimaryFailures: KeptCodexTurn[] = []
  for (const turn of all) {
    if (turn.threadId === input.threadId && turn.status === 'failed' && turn.error != null) {
      const key = agentJournalItemKey(codexTerminalRowIdentity(turn.threadId, turn.turnId))
      if (!(await input.journal?.reads.itemBody(key).catch(() => null))) {
        missingPrimaryFailures.push(turn)
      }
    }
  }
  return {
    ...kept,
    turns: seeding.withBackgroundCommands(available, current, helpers.leads.settled),
    spawns,
    ...(open ? { open } : {}),
    // Last, after restate: the tracker has seen each such helper working, so this end closes it.
    settleUnrebuilt: () => {
      seeding.settleRestoredHelpers(input, all, recovery, coalesced, confirmed, runningTools)
      for (const { threadId, turnId, completedAt, error } of missingPrimaryFailures) {
        input.translator.handle({
          type: 'notification',
          sessionId: input.sessionId,
          threadId,
          method: 'error',
          ...(typeof completedAt === 'number' ? { observedAt: completedAt * 1000 } : {}),
          params: { threadId, turnId, error, willRetry: false }
        })
      }
      if (missingPrimaryFailures.length > 0) {
        input.translator.flush()
      }
    }
  }
}

/** Saved running commands ([threadId, itemId, row]) whose rows the rebuild didn't settle. */
async function stillRunning(
  journal: { reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'itemBody'> } | null,
  open: readonly string[][]
): Promise<string[][]> {
  const kept: string[][] = []
  for (const entry of open) {
    const row = entry[2]
    const body = row && journal ? await journal.reads.itemBody(row).catch(() => null) : null
    if (body?.kind !== 'tool-call' || body.state === 'running') {
      kept.push(entry)
    }
  }
  return kept
}

const HELPER_TURN_CONCURRENCY = 4
const HELPER_TURN_BUDGET_MS = 10_000

/** Latest-turn reads of rebuilt helpers the snapshot didn't follow, a few at once. */
async function readKeptCodexHelperTurns(input: {
  connection: Pick<CodexAppServerConnection, 'request'>
  translator: Pick<
    CodexJournalTranslator,
    'seedKeptTurns' | 'seedTurnOrdinals' | 'seedRunningItems'
  >
  threadIds: readonly string[]
  timeoutMs: number
  signal?: AbortSignal
  onError: (threadId: string, error: unknown) => void
}): Promise<KeptCodexTurn[]> {
  if (input.signal?.aborted) {
    return []
  }
  const deadline = Date.now() + HELPER_TURN_BUDGET_MS
  const reads = await readBounded(
    input.threadIds,
    HELPER_TURN_CONCURRENCY,
    deadline,
    (threadId, ms) =>
      readKeptThread({
        connection: input.connection,
        translator: input.translator,
        threadId,
        primary: false,
        source: null,
        timeoutMs: Math.min(input.timeoutMs, ms),
        onError: input.onError
      }),
    input.signal
  )
  return reads.flatMap((read) => {
    if (!read?.turn) {
      return []
    }
    seeding.seedKeptTurn(input.translator, read.turn)
    return [read.turn]
  })
}

const CODEX_PROMPT_PREFIX = 'codex-prompt:'
const MCP_ELICITATION_MARKER = ':mcp-elicitation:'

function legacyMcpElicitationIdentity(
  key: string,
  body: AgentJournalItemBody,
  currentFence: string
): AgentJournalItemIdentity | null {
  if (
    (body.kind !== 'approval' && body.kind !== 'question') ||
    body.resolution.state !== 'pending'
  ) {
    return null
  }
  const identity = parseAgentJournalItemKey(key)
  if (identity?.provider !== 'orca' || !identity.clientMessageId.startsWith(CODEX_PROMPT_PREFIX)) {
    return null
  }
  const markerAt = identity.clientMessageId.indexOf(
    MCP_ELICITATION_MARKER,
    CODEX_PROMPT_PREFIX.length
  )
  if (markerAt === -1) {
    return null
  }
  const tail = identity.clientMessageId.slice(markerAt + MCP_ELICITATION_MARKER.length)
  return tail.startsWith(`${currentFence}:`) ? null : identity
}

/** Tombstone orphaned pending MCP elicitations from other fences before replay opens the live card. */
export async function healLegacyKeptCodexMcpElicitations(input: {
  relayId: string
  journal: { reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'visitItems'> }
  translator: Pick<CodexJournalTranslator, 'tombstonePrompts'>
  signal?: AbortSignal
  onError?: (error: unknown) => void
}): Promise<number> {
  const currentFence = codexMcpElicitationRelayFence(input.relayId)
  const stale: AgentJournalItemIdentity[] = []
  try {
    await input.journal.reads.visitItems(
      { kinds: ['approval', 'question'], ...(input.signal ? { signal: input.signal } : {}) },
      (key, _sequence, body) => {
        const identity = legacyMcpElicitationIdentity(key, body, currentFence)
        if (identity) {
          stale.push(identity)
        }
      }
    )
  } catch (error) {
    if (!input.signal?.aborted) {
      input.onError?.(error)
    }
    return 0
  }
  if (stale.length === 0 || input.signal?.aborted) {
    return 0
  }
  const digest = digestPayload(stale.map(agentJournalItemKey).sort().join('\n')).slice(0, 16)
  const admission = input.translator.tombstonePrompts(
    `heal-legacy-mcp-elicitations:${encodeURIComponent(input.relayId)}:${digest}`,
    stale
  )
  if (!admission.accepted) {
    input.onError?.(new Error(`tombstoning legacy MCP elicitations rejected: ${admission.reason}`))
    return 0
  }
  return stale.length
}
