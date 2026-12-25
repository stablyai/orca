import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/items/journal-domain-item'
import {
  readJournalDomainOperationWindow,
  type JournalOperationWindowAnchors
} from '../native-chat/agent-session-journal/operation-window/journal-domain-operation-window'
import { JournalSqlScope } from '../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import type { ResolveDispatchInput } from '../native-chat/agent-session-journal/journal-store-contracts'
import {
  codexAcceptedSend,
  codexTurnLifecycleIdentity
} from '../codex/structured/journal/codex-structured-journal-translation-turns'
import { createCodexDispatchEchoes } from '../codex/structured/turns/codex-structured-dispatch-echo'
import { claudeTurnLifecycleIdentity } from '../claude/structured/turns/claude-turn-lifecycle-item'
import { resolveClaudeReplayTurn } from '../claude/structured/turns/claude-replay-turn-resolution'
import { waitForReplay } from '../claude/structured/dispatch/claude-structured-dispatch-waiters'
import type { ClaudeLateDispatchOutcome } from '../claude/structured/claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude/structured/claude-structured-session-state'
import type { AgentJournalItemIdentity } from '../../shared/agent-session/journal/agent-session-journal-identity'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalAnsweredTurnIdentity,
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalTurnJoin,
  AgentJournalTurnLifecycleState
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { watchBotTurnEnds } from './bot-run-turn-watch'
import { turnFailed } from './automations/bot-background-run'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import { structuredAgentSessionRefusalLine } from '../../shared/agent-session/requests/structured-agent-session-turn-failure'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import { PiRpcTurns } from '../pi/rpc/rpc-turns'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { PiRpcJoinedTurns } from '../pi/rpc/rpc-joined-turns'

const target = { sessionId: 'chat', epoch: 'epoch' }
const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

/** A real chat journal, written by the same writers the host uses. */
function chatJournal(agent: 'codex' | 'claude' | 'pi', turn: AgentJournalItemIdentity) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-bot-run-turn-'))
  const db = new Database(join(directory, 'journal.sqlite'))
  cleanups.push(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace','epoch',0,1)`
  ).run()
  const facts = {
    identity: {
      sessionId: 'chat',
      workspaceId: 'workspace',
      hostId: 'host',
      agent,
      providerHandle: agent === 'codex' ? codexProviderHandle('thread') : null
    }
  }
  let now = 1_800_000_000_000
  const transaction = <T>(run: () => T): T => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = run()
      db.exec('COMMIT')
      return value
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return {
    turnItemId: agentJournalItemKey(turn),
    admit: (id: string): string => {
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: id }]
      }
      const payloadFingerprint = agentSessionSendBodyFingerprint('chat', body)
      transaction(() =>
        applyJournalDomainSubmission(
          db,
          directory,
          target,
          {
            kind: 'submission',
            input: {
              clientMessageId: id,
              body,
              payloadFingerprint,
              fence: 1,
              origin: 'client',
              source: { kind: 'user' },
              handoverRecorded: true
            }
          },
          facts,
          now++
        )
      )
      return payloadFingerprint
    },
    dispatch: (input: ResolveDispatchInput) =>
      transaction(() => applyJournalDomainDispatch(db, target, { kind: 'dispatch', input }, now++)),
    /** The provider's receipt, as the host settles it. */
    accept: (clientMessageId: string, receipt: AcceptedReceipt) =>
      transaction(() =>
        applyJournalDomainDispatch(
          db,
          target,
          {
            kind: 'dispatch',
            input: { clientMessageId, state: 'accepted', ...receipt, fence: 1 }
          },
          now++
        )
      ),
    writeTurn: (
      state: AgentJournalTurnLifecycleState,
      outcome?: AgentJournalTurnOutcome,
      userItemId = agentJournalSubmissionKey('person')
    ) =>
      transaction(() =>
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity: turn,
            body: {
              kind: 'turn',
              turnId: 'turn-1',
              state,
              ...(outcome ? { outcome } : {}),
              userItemId
            },
            options: { turnScope: { kind: 'thread' }, fence: 1 }
          },
          now++
        )
      ),
    writeTurnItem: (identity: AgentJournalItemIdentity, body: AgentJournalItemBody) =>
      transaction(() =>
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity,
            body,
            options: {
              turnScope: {
                kind: 'turn',
                turnItemId: agentJournalItemKey(turn)
              },
              fence: 1
            }
          },
          now++
        )
      ),
    window: (anchors: JournalOperationWindowAnchors = { operationIds: ['run'] }) =>
      readJournalDomainOperationWindow(new JournalSqlScope(db, 'chat', 'epoch'), anchors)
  }
}

type AcceptedReceipt = {
  providerIdentity: AgentJournalItemIdentity
  answeredInTurn?: AgentJournalAnsweredTurnIdentity
}

/** A person's turn runs; the run is steered into it, and the provider's receipts settle both. */
async function steeredRunEndsWithFailedTurn(
  journal: ReturnType<typeof chatJournal>,
  receipts: { person: AcceptedReceipt; run: () => AcceptedReceipt }
) {
  journal.admit('person')
  journal.dispatch({
    clientMessageId: 'person',
    state: 'pending',
    turnScope: { kind: 'thread' },
    fence: 1
  })
  journal.writeTurn('running')
  journal.accept('person', receipts.person)
  const fingerprint = journal.admit('run')
  journal.dispatch({
    clientMessageId: 'run',
    state: 'pending',
    turnScope: { kind: 'turn', turnItemId: journal.turnItemId },
    fence: 1
  })
  journal.accept('run', receipts.run())

  let emit: (event: { type: string; completion?: { sessionId: string } }) => void = () => {}
  let reads = 0
  const host = {
    subscribeTurnCompletions: (listener: { emit: typeof emit }) => {
      emit = listener.emit
      return () => {}
    },
    subscribe: async () => () => {},
    currentWork: async () => null,
    journalReads: async () => ({
      queue: async () => ({ kind: 'get' as const, card: null }),
      operationWindow: async () => {
        reads += 1
        return journal.window()
      }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every host read the watch makes; its journal reads are the real ones
  const watch = watchBotTurnEnds(host as never)
  let settled = false
  const ended = watch
    .next({ sessionId: 'chat', clientMessageId: 'run', fingerprint })
    .finally(() => (settled = true))
  await vi.waitFor(() => expect(reads).toBe(1))
  // The shared turn still runs: the run has not ended.
  expect(settled).toBe(false)

  journal.writeTurn('completed', 'failure')
  emit({ type: 'completion', completion: { sessionId: 'chat' } })
  // A failed ending, never the other message's answer: delivery records it failed, with Rerun.
  expect(await ended).toMatchObject({ outcome: 'failure', message: '' })
}

const codexEcho = (ordinal: number): AgentJournalItemIdentity => ({
  provider: 'codex',
  threadId: 'thread',
  turnId: 'turn-1',
  ordinal
})

it('a Codex run steered into a turn waits for it, and fails when that turn fails', async () => {
  const echoes = createCodexDispatchEchoes()
  const sent = (clientMessageId: string, via: AgentJournalTurnJoin) => {
    echoes.arm(clientMessageId)
    echoes.expect(clientMessageId, 'thread', via, 'turn-1')
    return echoes.sentVia(clientMessageId)
  }
  const journal = chatJournal('codex', codexTurnLifecycleIdentity('chat', 'turn-1'))
  await steeredRunEndsWithFailedTurn(journal, {
    person: codexAcceptedSend('chat', codexEcho(0), sent('person', 'start')),
    // How a window numbers the echo says nothing about whether the send opened the turn.
    run: () => codexAcceptedSend('chat', codexEcho(0), sent('run', 'steer'))
  })
})

it('a Claude run steered into a turn waits for it, and fails when that turn fails', async () => {
  const providerSession = '00000000-0000-4000-8000-00000000c1a0'
  const sent = 'ec94ea32-e87c-4cef-9ff1-be319d2e77a5'
  const turn = claudeTurnLifecycleIdentity(providerSession, 'turn-1')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replay correlation reads only these fields; the translator holds the person's running turn
  const session = {
    providerSessionId: providerSession,
    dispatchSequence: 0,
    dispatchWaiters: [],
    retiredDispatchWaiters: [],
    translator: {
      currentTurnId: 'turn-1',
      turnCycle: {
        ownsLiveProviderCycle: true,
        confirmProviderCycle: () => {},
        identity: turn
      }
    }
  } as unknown as ClaudeSession
  await steeredRunEndsWithFailedTurn(chatJournal('claude', turn), {
    person: {
      providerIdentity: {
        provider: 'claude',
        sessionId: providerSession,
        uuid: 'person'
      }
    },
    run: () => {
      // Claude replays the steered prompt into its running turn.
      waitForReplay(session, false, sent, 'key', 'run', null)
      const settled: ClaudeLateDispatchOutcome[] = []
      resolveClaudeReplayTurn(
        session,
        {
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: 'run' }] },
          parent_tool_use_id: null,
          session_id: providerSession,
          uuid: sent
        },
        (outcome) => settled.push(outcome)
      )
      const [receipt] = settled
      if (!receipt || !('providerIdentity' in receipt)) {
        throw new Error('Claude did not accept the steered run')
      }
      return receipt
    }
  })
})

it('a Pi run steered into a turn waits for it, and fails when that turn fails', async () => {
  // Frames Pi sent when a prompt arrived while its turn ran a tool (rpc/__fixtures__/steer-followup.jsonl).
  const frames = readFileSync(
    join(__dirname, '../pi/rpc/__fixtures__/steer-followup.jsonl'),
    'utf8'
  )
    .trim()
    .split('\n')
    .map((line) => {
      const { dir, raw }: { dir: 'in' | 'out'; raw: string } = JSON.parse(line)
      const frame: JsonlRpcRecord = JSON.parse(raw)
      return { dir, frame }
    })
  const accepted = new Map<string, AcceptedReceipt>()
  let joined: PiRpcJoinedTurns | undefined
  const lane = new JsonlRpcTimelineLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'chat',
    agent: 'pi',
    generation: 'g',
    namespace: 'chat',
    pauseReading: () => {},
    resumeReading: () => {},
    onInputAccepted: (id) => accepted.set(id, joined!.accepted(id)),
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  const turns = new PiRpcTurns({
    lane,
    generation: 'g',
    send: async () => {},
    request: () => new Promise(() => {}),
    settled: () => {},
    accepting: (id, opener) => joined!.accepting(id, opener),
    idle: () => {},
    showsIdleRow: () => true,
    failed: (error) => {
      throw error
    }
  })
  joined = new PiRpcJoinedTurns(turns, lane)
  // The person's prompt opens the turn; the run's is sent while it runs; a follow-up comes after.
  const ids = ['person', 'run', 'later']
  let turn: AgentJournalItemIdentity | null = null
  for (const { dir, frame } of frames) {
    if (dir === 'in' && frame.type === 'prompt') {
      const { id: _requestId, ...prompt } = frame
      void turns.submit(ids.shift()!, 1_800_000_000_000, prompt)
      await Promise.resolve()
    } else if (dir === 'out' && (frame.type !== 'response' || frame.command === 'prompt')) {
      turns.receive(frame)
      turn ??= lane.openTurnIdentity
    }
    if (accepted.has('run')) {
      break
    }
  }
  expect(turn).not.toBeNull()
  // The idle send opened the turn; only the one sent while it ran joined it.
  expect(accepted.get('person')?.answeredInTurn).toBeUndefined()
  expect(accepted.get('run')).toMatchObject({
    answeredInTurn: { turn, via: 'steer' }
  })
  await steeredRunEndsWithFailedTurn(chatJournal('pi', turn!), {
    person: accepted.get('person')!,
    run: () => accepted.get('run')!
  })
})

it("a run whose Codex never started says why, not only that the turn didn't finish", async () => {
  const journal = chatJournal('codex', codexTurnLifecycleIdentity('chat', 'turn-1'))
  const fingerprint = journal.admit('run')
  // As the host records a thread Codex refused to start.
  const failure = agentSessionFailureFact('startFailed', {
    detail: {
      text: 'failed to load configuration: url is not supported for stdio\nin `mcp_servers.notion`',
      audience: 'person'
    }
  })
  journal.dispatch({
    clientMessageId: 'run',
    state: 'rejected',
    fence: 1,
    ...agentSessionFailureWords(failure, {
      surface: 'rejection',
      agentName: 'Codex'
    })
  })
  const host = {
    subscribeTurnCompletions: () => () => {},
    subscribe: async () => () => {},
    currentWork: async () => null,
    journalReads: async () => ({
      queue: async () => ({ kind: 'get' as const, card: null }),
      operationWindow: async () => journal.window()
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every host read the watch makes; its journal reads are the real ones
  const ended = await watchBotTurnEnds(host as never).next({
    sessionId: 'chat',
    clientMessageId: 'run',
    fingerprint
  })
  expect(ended).toMatchObject({ outcome: 'failure', message: '' })
  expect(
    structuredAgentSessionRefusalLine('refusal' in ended ? ended.refusal : null, 'Codex')
  ).toBe(
    "Codex couldn't start: failed to load configuration: url is not supported for stdio in `mcp_servers.notion`"
  )
})
it('a run whose turn was cut before recording an outcome ends interrupted, not unread', async () => {
  const echoes = createCodexDispatchEchoes()
  echoes.arm('run')
  echoes.expect('run', 'thread', 'start', 'turn-1')
  const journal = chatJournal('codex', codexTurnLifecycleIdentity('chat', 'turn-1'))
  const fingerprint = journal.admit('run')
  journal.dispatch({
    clientMessageId: 'run',
    state: 'pending',
    turnScope: { kind: 'thread' },
    fence: 1
  })
  journal.accept('run', codexAcceptedSend('chat', codexEcho(0), echoes.sentVia('run')))
  // As the host records a turn whose agent exited with Orca.
  journal.writeTurn('interrupted', undefined, agentJournalSubmissionKey('run'))
  const host = {
    subscribeTurnCompletions: () => () => {},
    subscribe: async () => () => {},
    currentWork: async () => null,
    journalReads: async () => ({
      queue: async () => ({ kind: 'get' as const, card: null }),
      operationWindow: async () => journal.window()
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every host read the watch makes; its journal reads are the real ones
  const ended = await watchBotTurnEnds(host as never).next({
    sessionId: 'chat',
    clientMessageId: 'run',
    fingerprint
  })
  expect(ended).toEqual({ outcome: 'failure', message: '', interrupted: true })
  // A cut turn never pushed a failure, so background runs don't count it as alerted.
  expect(turnFailed(ended)).toBe(false)
})

it('a bot-run wake reads the operation window without tool output', async () => {
  const journal = chatJournal('codex', codexTurnLifecycleIdentity('chat', 'turn-1'))
  const fingerprint = journal.admit('run')
  journal.dispatch({
    clientMessageId: 'run',
    state: 'pending',
    turnScope: { kind: 'thread' },
    fence: 1
  })
  journal.accept('run', { providerIdentity: codexEcho(0) })
  journal.writeTurn('running', undefined, agentJournalSubmissionKey('run'))
  const toolOutput = 'line of tool output\n'.repeat(2_000)
  journal.writeTurnItem(codexEcho(1), {
    kind: 'tool-call',
    name: 'shell',
    callId: 'tool-1',
    input: {},
    state: 'completed',
    output: {
      head: toolOutput,
      byteLength: toolOutput.length,
      digest: 'd',
      truncated: false
    }
  })

  let emitBatch: (event: { type: string }) => void = () => {}
  const calls: {
    anchors: JournalOperationWindowAnchors
    toolHead: string | undefined
  }[] = []
  const host = {
    subscribeTurnCompletions: () => () => {},
    subscribe: async (listener: { emit: typeof emitBatch }) => {
      emitBatch = listener.emit
      return () => {}
    },
    currentWork: async () => null,
    journalReads: async () => ({
      queue: async () => ({ kind: 'get' as const, card: null }),
      operationWindow: async (anchors: JournalOperationWindowAnchors) => {
        const result = journal.window(anchors)
        const tool = result.snapshot.items.find((item) => item.body.kind === 'tool-call')?.body
        calls.push({
          anchors,
          toolHead: tool?.kind === 'tool-call' ? tool.output?.head : undefined
        })
        return result
      }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every host read the watch makes; its journal reads are the real ones
  const ended = watchBotTurnEnds(host as never).next({
    sessionId: 'chat',
    clientMessageId: 'run',
    fingerprint
  })
  await vi.waitFor(() => expect(calls.length).toBe(1))

  journal.writeTurnItem(codexEcho(2), {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'done' }]
  })
  journal.writeTurnItem(codexEcho(3), {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'NO_REPLY' }]
  })
  journal.writeTurn('completed', 'success', agentJournalSubmissionKey('run'))
  emitBatch({ type: 'batch' })

  expect(await ended).toEqual({ outcome: 'success', message: 'done' })
  expect(calls.length).toBeGreaterThanOrEqual(2)
  for (const call of calls) {
    expect(call.anchors.withoutToolOutput).toBe(true)
    expect(call.toolHead).toBe('')
  }
})

it('detaches a disposed turn watch while its journal read is still waiting', async () => {
  const pending = Promise.withResolvers<never>()
  const entered = Promise.withResolvers<void>()
  let subscribed = false
  const host = {
    subscribeTurnCompletions: () => () => {},
    subscribe: async () => {
      subscribed = true
      return () => {
        subscribed = false
      }
    },
    journalReads: () => {
      entered.resolve()
      return pending.promise
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this host implements the watch's pending journal-read and subscription boundaries
  const watch = watchBotTurnEnds(host as never)
  const end = watch.next({
    sessionId: 'session',
    clientMessageId: 'message',
    fingerprint: 'body'
  })
  const result = end.catch((error: unknown) => error)
  await entered.promise
  expect(subscribed).toBe(true)
  watch.dispose()
  expect(subscribed).toBe(false)
  pending.reject(new Error('missing journal'))
  expect(await result).toBeInstanceOf(Error)
})

it('skips output-only streaming batches, scopes anchored turns, and aborts reads on dispose', async () => {
  vi.useFakeTimers()
  try {
    const journal = chatJournal('codex', codexTurnLifecycleIdentity('thread', 'turn-1'))
    const fingerprint = journal.admit('run')
    journal.dispatch({
      clientMessageId: 'run',
      state: 'pending',
      turnScope: { kind: 'thread' },
      fence: 1
    })
    journal.accept('run', { providerIdentity: codexEcho(0) })
    journal.writeTurn('running', undefined, agentJournalSubmissionKey('run'))

    let emitEvent: (event: Record<string, unknown>) => void = () => {}
    const windowAnchors: JournalOperationWindowAnchors[] = []
    const firstRead = Promise.withResolvers<void>()
    const currentWork = vi.fn(async () => null)
    const host = {
      subscribeTurnCompletions: () => () => {},
      subscribe: async (listener: { emit: typeof emitEvent }) => {
        emitEvent = listener.emit
        return () => {}
      },
      currentWork,
      journalReads: async () => ({
        queue: async () => ({ kind: 'get' as const, card: null }),
        operationWindow: async (anchors: JournalOperationWindowAnchors) => {
          windowAnchors.push(anchors)
          firstRead.resolve()
          return journal.window(anchors)
        }
      })
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements the watch host surface while executing real journal window reads.
    const watch = watchBotTurnEnds(host as never)
    const ended = watch.next({
      sessionId: 'chat',
      clientMessageId: 'run',
      fingerprint
    })
    await firstRead.promise
    expect(windowAnchors[0]).toMatchObject({
      withoutToolOutput: true
    })
    expect(windowAnchors[0]?.throughAnchoredTurns).toBeUndefined()
    // Running turns do not need a currentWork read until they settle.
    expect(currentWork).not.toHaveBeenCalled()

    // Initial snapshot wakes once and seeds baseline; output-only streaming batches do not wake.
    const runningTurn = { turnId: 'turn-1', state: 'running' }
    emitEvent({
      type: 'snapshot',
      page: { latestTurn: runningTurn, actionablePromptIds: [], working: true }
    })
    await vi.advanceTimersByTimeAsync(350)
    expect(windowAnchors.length).toBe(2)

    for (let i = 0; i < 5; i += 1) {
      emitEvent({
        type: 'batch',
        latestTurn: runningTurn,
        actionablePromptIds: [],
        working: true,
        batch: {
          items: [
            {
              itemId: `msg-${i}`,
              body: {
                kind: 'message',
                role: 'assistant',
                blocks: [{ type: 'text', text: 'chunk' }]
              }
            }
          ],
          submissions: [],
          removedItemIds: []
        }
      })
    }
    await vi.advanceTimersByTimeAsync(2_500)
    expect(windowAnchors.length).toBe(2)

    // A turn completion row wakes the watch and resolves the turn.
    journal.writeTurnItem(codexEcho(1), {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'all set' }]
    })
    journal.writeTurn('completed', 'success', agentJournalSubmissionKey('run'))
    emitEvent({
      type: 'batch',
      latestTurn: { turnId: 'turn-1', state: 'completed', outcome: 'success' },
      actionablePromptIds: [],
      working: false,
      batch: {
        items: [
          {
            itemId: journal.turnItemId,
            body: {
              kind: 'turn',
              turnId: 'turn-1',
              state: 'completed',
              outcome: 'success'
            }
          }
        ],
        submissions: [],
        removedItemIds: []
      }
    })
    await vi.advanceTimersByTimeAsync(350)

    expect(await ended).toEqual({ outcome: 'success', message: 'all set' })
    expect(windowAnchors.length).toBe(3)

    // Verify dispose() aborts the signal passed to operationWindow.
    let observedSignal: AbortSignal | undefined
    const blocked = Promise.withResolvers<never>()
    const entered = Promise.withResolvers<void>()
    const abortHost = {
      subscribeTurnCompletions: () => () => {},
      subscribe: async () => () => {},
      currentWork: async () => null,
      journalReads: async () => ({
        queue: async () => ({ kind: 'get' as const, card: null }),
        operationWindow: (
          _anchors: JournalOperationWindowAnchors,
          options?: { signal?: AbortSignal }
        ) => {
          observedSignal = options?.signal
          entered.resolve()
          return blocked.promise
        }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements the watch host surface for abort propagation testing.
    const abortWatch = watchBotTurnEnds(abortHost as never)
    const abortedRun = abortWatch
      .next({ sessionId: 'chat', clientMessageId: 'run', fingerprint })
      .catch((error: unknown) => error)
    await entered.promise
    expect(observedSignal?.aborted).toBe(false)
    abortWatch.dispose()
    expect(observedSignal?.aborted).toBe(true)
    blocked.reject(new Error('aborted'))
    expect(await abortedRun).toBeInstanceOf(Error)
  } finally {
    vi.useRealTimers()
  }
})

it('wakes on initial and mid-stream snapshots even when follow-up work batches repeat the signature', async () => {
  vi.useFakeTimers()
  try {
    const startWatch = async () => {
      const journal = chatJournal('codex', codexTurnLifecycleIdentity('thread', 'turn-1'))
      const fingerprint = journal.admit('run')
      journal.dispatch({
        clientMessageId: 'run',
        state: 'pending',
        turnScope: { kind: 'thread' },
        fence: 1
      })
      journal.accept('run', { providerIdentity: codexEcho(0) })
      journal.writeTurn('running', undefined, agentJournalSubmissionKey('run'))
      let emitEvent: (event: Record<string, unknown>) => void = () => {}
      let reads = 0
      const firstRead = Promise.withResolvers<void>()
      const host = {
        subscribeTurnCompletions: () => () => {},
        subscribe: async (listener: { emit: typeof emitEvent }) => {
          emitEvent = listener.emit
          return () => {}
        },
        currentWork: async () => null,
        journalReads: async () => ({
          queue: async () => ({ kind: 'get' as const, card: null }),
          operationWindow: async (anchors: JournalOperationWindowAnchors) => {
            reads += 1
            firstRead.resolve()
            return journal.window(anchors)
          }
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements the watch host surface while executing real journal window reads.
      const ended = watchBotTurnEnds(host as never).next({
        sessionId: 'chat',
        clientMessageId: 'run',
        fingerprint
      })
      await firstRead.promise
      return {
        journal,
        emit: (event: Record<string, unknown>) => emitEvent(event),
        ended,
        reads: () => reads
      }
    }

    const failedTurn = { turnId: 'turn-1', state: 'completed', outcome: 'failure' }

    // Initial subscribe snapshot arrives after first read saw running, already carrying the settled turn.
    const initial = await startWatch()
    initial.journal.writeTurn('completed', 'failure', agentJournalSubmissionKey('run'))
    initial.emit({
      type: 'snapshot',
      page: { latestTurn: failedTurn, actionablePromptIds: [], working: false }
    })
    initial.emit({
      type: 'batch',
      latestTurn: failedTurn,
      actionablePromptIds: [],
      working: false,
      batch: { items: [], submissions: [], removedItemIds: [] }
    })
    await vi.advanceTimersByTimeAsync(350)
    expect(await initial.ended).toMatchObject({ outcome: 'failure', message: '' })
    expect(initial.reads()).toBe(2)

    // Mid-stream snapshot (e.g. unexpected death / catch-up overflow) + identical refresh batch.
    const midStream = await startWatch()
    midStream.emit({
      type: 'snapshot',
      page: {
        latestTurn: { turnId: 'turn-1', state: 'running' },
        actionablePromptIds: [],
        working: true
      }
    })
    await vi.advanceTimersByTimeAsync(350)
    expect(midStream.reads()).toBe(2)
    midStream.journal.writeTurn('completed', 'failure', agentJournalSubmissionKey('run'))
    midStream.emit({
      type: 'snapshot',
      page: { latestTurn: failedTurn, actionablePromptIds: [], working: false }
    })
    midStream.emit({
      type: 'batch',
      latestTurn: failedTurn,
      actionablePromptIds: [],
      working: false,
      batch: { items: [], submissions: [], removedItemIds: [] }
    })
    await vi.advanceTimersByTimeAsync(350)
    expect(await midStream.ended).toMatchObject({ outcome: 'failure', message: '' })
    expect(midStream.reads()).toBe(3)
  } finally {
    vi.useRealTimers()
  }
})
