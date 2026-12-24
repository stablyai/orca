import { vi } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalStopEvent } from '../../../native-chat/agent-session-journal/durable-rows/journal-row-schema'
import {
  errorRows,
  openStopJournal
} from '../../../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import { codexAcquisitionNotificationHandler } from '../acquisition/codex-structured-acquisition-notification'
import { createCodexJournalTranslator } from './codex-structured-journal-translation'

// Codex's error rows for a failed turn, as the chat shows them: each frame enters through the real
// notification handler, which stamps its receipt, then the real translator and the real journal
// writer, against the Stop that writer saved.
export const NOW = 1_800_000_000_000
// The Stop's window, written out: the production constant doesn't exist before the fix.
export const WINDOW_MS = 30_000
const TURN = 'provider-turn'
const THREAD = 'thread-1'
// A child agent's thread, whose own turn ids are Codex's to choose.
const CHILD_THREAD = 'child-thread'
const ERROR = { message: 'stream disconnected before completion' }
const terminalRow = (thread: string) =>
  agentJournalItemKey({
    provider: 'orca',
    clientMessageId: `terminal-failure:codex:${JSON.stringify([thread, TURN])}`
  })
export const TERMINAL_ROW = terminalRow(THREAD)
export const CHILD_TERMINAL_ROW = terminalRow(CHILD_THREAD)
// The frame members these tests send; each is optional because Codex can leave any of them out.
type CodexTurn = { id?: string; status?: string; error?: typeof ERROR }
type NoticeTurn = { turnId?: string }
type CodexFrame = NoticeTurn & { turn?: CodexTurn; willRetry?: boolean; error?: typeof ERROR }
let journal: ReturnType<typeof openStopJournal> | null = null

/** Closes the journal the last `codexTurn` opened. */
export function closeCodexTurn(): void {
  journal?.close()
  journal = null
}

/** A running Codex turn. `deferred`: the writer resolves writes only when drained.
 *  `transitions`: the sink settles turns as the production sink does. */
export function codexTurn(
  options: { deferred?: boolean; command?: true; transitions?: true } = {}
) {
  journal?.close()
  journal = openStopJournal({ deferred: options.deferred, transitions: options.transitions })
  const chat = journal
  const translator = createCodexJournalTranslator({
    sink: chat.sink,
    primaryThreadId: () => THREAD,
    sessionId: 'chat-1'
  })
  // A compaction: its journal turn is the command's own, and a provider turn carries it.
  const beginCompaction = (name: string) =>
    translator.beginCommand({
      clientMessageId: name,
      turnId: `${name}-turn`,
      identity: { provider: 'orca', clientMessageId: `${name}-turn-row` },
      resultIdentity: { provider: 'orca', clientMessageId: `${name}-result` },
      running: { kind: 'turn', turnId: `${name}-turn`, state: 'running', startedAt: NOW - 60_000 }
    })
  if (options.command) {
    beginCompaction('command')
  }
  let receivedAt = NOW
  const delivered: (() => unknown)[] = []
  const notificationRetries = {
    handle: (sessionId: string, method: string, params: unknown, observedAt?: number) =>
      translator.handle({
        type: 'notification',
        sessionId,
        threadId: THREAD,
        method,
        params,
        ...(observedAt === undefined ? {} : { observedAt })
      })
  }
  const receive = codexAcquisitionNotificationHandler({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these frames read no acquisition settings.
    acquisition: {} as never,
    sessionId: 'chat-1',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these two members.
    dispatchEchoes: { latestSequence: () => 0, observeStatus: () => {} } as never,
    primaryThreadId: () => THREAD,
    observeRealtime: undefined,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler calls only handle.
    notificationRetries: notificationRetries as never,
    deliver: (_acquisition, _sessionId, event) => {
      delivered.push(event)
    },
    now: () => receivedAt
  })
  // Received at `at`; the translator gets to it at `processedAt`, which a busy host makes later.
  const send = (method: string, params: CodexFrame, at: number, processedAt = at) => {
    receivedAt = at
    receive(method, { threadId: THREAD, ...params })
    vi.setSystemTime(processedAt)
    return delivered.splice(0).map((event) => event())
  }
  send('turn/started', { turn: { id: TURN } }, NOW - 60_000)
  chat.drain()
  const stopTurn = options.command ? 'command-turn' : TURN
  const turnRecord = (turnId = stopTurn) =>
    chat
      .items()
      .map((item) => readAgentJournalTurn(item.body))
      .find((turn) => turn?.turnId === turnId)
  return {
    /** Codex starts a new turn under the same provider turn id. */
    started: (at: number) => send('turn/started', { turn: { id: TURN } }, at),
    /** Another compaction that Codex runs and ends as interrupted, with no row of its own. */
    otherCompaction: (name: string, at: number) => {
      beginCompaction(name)
      send('turn/started', { turn: { id: `${name}-provider` } }, at)
      send('turn/completed', { turn: { id: `${name}-provider`, status: 'interrupted' } }, at)
    },
    /** A child thread's turn under the same provider turn id, started then failed. */
    childFailed: (startedAt: number, failedAt: number) => {
      const child = (method: string, params: CodexFrame, at: number) => {
        vi.setSystemTime(at)
        const event = { type: 'notification', sessionId: 'chat-1', method, observedAt: at } as const
        translator.handle({ ...event, threadId: CHILD_THREAD, params })
      }
      child('turn/started', { turn: { id: TURN } }, startedAt)
      child('turn/completed', { turn: { id: TURN, status: 'failed', error: ERROR } }, failedAt)
    },
    stop: (reason: JournalStopEvent['reason'], turnId = stopTurn) => chat.stop(reason, NOW, turnId),
    notice: (at: number, processedAt?: number, names: NoticeTurn = { turnId: TURN }) =>
      send('error', { ...names, willRetry: false, error: ERROR }, at, processedAt),
    failed: (at: number, turn: CodexTurn = { id: TURN }) =>
      send('turn/completed', { turn: { ...turn, status: 'failed', error: ERROR } }, at),
    completed: (at: number) =>
      send('turn/completed', { turn: { id: TURN, status: 'completed' } }, at),
    reject: chat.reject,
    drain: () => chat.drain(),
    errors: () => errorRows(chat.items()),
    turns: () =>
      chat
        .items()
        .map((item) => readAgentJournalTurn(item.body)?.turnId)
        .filter((turnId) => turnId !== undefined),
    turn: turnRecord,
    outcome: (turnId = stopTurn) => turnRecord(turnId)?.outcome
  }
}
