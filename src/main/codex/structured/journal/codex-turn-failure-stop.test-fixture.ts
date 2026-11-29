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
const ERROR = { message: 'stream disconnected before completion' }
export const TERMINAL_ROW = agentJournalItemKey({
  provider: 'orca',
  clientMessageId: `terminal-failure:codex:${JSON.stringify([THREAD, TURN])}`
})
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

/** A running Codex turn. `deferred`: the writer resolves writes only when drained. */
export function codexTurn(options: { deferred?: boolean; command?: true } = {}) {
  journal?.close()
  journal = openStopJournal({ deferred: options.deferred })
  const chat = journal
  const translator = createCodexJournalTranslator({
    sink: chat.sink,
    primaryThreadId: () => THREAD,
    sessionId: 'chat-1'
  })
  if (options.command) {
    // A compaction: its journal turn is the command's own, and a provider turn carries it.
    translator.beginCommand({
      clientMessageId: 'compact',
      turnId: 'command-turn',
      identity: { provider: 'orca', clientMessageId: 'command-turn-row' },
      resultIdentity: { provider: 'orca', clientMessageId: 'command-result' },
      running: { kind: 'turn', turnId: 'command-turn', state: 'running', startedAt: NOW - 60_000 }
    })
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
  return {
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
    outcome: (turnId = stopTurn) =>
      chat
        .items()
        .map((item) => readAgentJournalTurn(item.body))
        .find((turn) => turn?.turnId === turnId)?.outcome
  }
}
