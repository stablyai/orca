import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/dispatch/journal-domain-dispatch'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/items/journal-domain-item'
import { readJournalSqlPoint } from '../native-chat/agent-session-journal/journal-sql-point-read'
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalTurnLifecycleState
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentChildWorkEvidence } from '../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { claudeTurnLifecycleIdentity } from '../claude/structured/turns/claude-turn-lifecycle-item'
import { createStructuredAgentSessionHostStatusFeed } from '../native-chat/agent-session-wire/observations/structured-agent-session-host-status-feed'
import { EMPTY_STATUS_FEED_STORE } from '../native-chat/agent-session-wire/observations/structured-agent-session-status-feed-store.test-fixture'
import { journalHead } from './bot-run-background-work.test-fixture'
import { watchBotTurnEnds } from './bot-run-turn-watch'

const NOW = 1_750_000_000_000
const cleanups: (() => void)[] = []

afterEach(() => {
  vi.useRealTimers()
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

const liveEdge = (
  id: string,
  kind: 'agent' | 'command' = 'agent',
  observedAt = NOW
): AgentChildWorkEvidence => ({
  type: 'live',
  observedAt,
  child: {
    handle: { idKind: 'task_id', id, runId: `toolu_${id}` },
    kind,
    residency: 'background',
    state: 'working',
    stoppable: true
  }
})

const endedEdge = (id: string, observedAt = NOW + 10): AgentChildWorkEvidence => ({
  type: 'ended',
  observedAt,
  handle: { idKind: 'task_id', id, runId: `toolu_${id}` },
  outcome: 'succeeded'
})

function createWatchHarness(
  provider: 'claude' | 'codex' | 'acp',
  opts?: { onReadBackgroundWork?: () => void }
) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-bg-watch-'))
  const db = new Database(join(dir, 'journal.sqlite'))
  cleanups.push(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  const sessionId = `chat-${provider}-1`
  const epoch = 'e1'
  const target = { sessionId, epoch, ownerToken: 'owner-1' }
  const turnIdentity = claudeTurnLifecycleIdentity(`provider-${provider}-1`, 'turn-1')
  const location = {
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    wslDistro: null,
    workspaceId: 'ws-example-1',
    workspaceKind: 'git-worktree'
  } as const
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,0,1)`
  ).run('ws-example-1', sessionId, epoch)

  const reads = journalSqlReads({ point: async (req) => readJournalSqlPoint(db, req) }, sessionId)
  let clock = NOW
  const runTx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      db.exec('COMMIT')
      return value
    } catch (error) {
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      throw error
    }
  }

  const clientMessageId = 'run-watch-1'
  const promptBody: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Run check' }]
  }
  const fingerprint = agentSessionSendBodyFingerprint(sessionId, promptBody)
  runTx(() =>
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId,
          body: promptBody,
          payloadFingerprint: fingerprint,
          fence: 1,
          origin: 'client',
          source: { kind: 'user' },
          handoverRecorded: true
        }
      },
      {
        identity: {
          sessionId,
          workspaceId: 'ws-example-1',
          hostId: LOCAL_EXECUTION_HOST_ID,
          agent: provider,
          providerHandle: null
        }
      },
      clock++
    )
  )
  runTx(() =>
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: {
          clientMessageId,
          state: 'accepted',
          providerIdentity: {
            provider: 'claude',
            sessionId: `provider-${provider}-1`,
            uuid: 'u-1'
          },
          fence: 1
        }
      },
      clock++
    )
  )

  const writeTurn = (state: AgentJournalTurnLifecycleState, reply?: string) => {
    if (reply) {
      runTx(() =>
        applyJournalDomainItem(
          db,
          target,
          {
            kind: 'item',
            identity: { provider: 'claude', sessionId: `provider-${provider}-1`, uuid: 'a-1' },
            body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: reply }] },
            options: {
              turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turnIdentity) },
              fence: 1
            }
          },
          clock++
        )
      )
    }
    runTx(() =>
      applyJournalDomainItem(
        db,
        target,
        {
          kind: 'item',
          identity: turnIdentity,
          body: {
            kind: 'turn',
            turnId: 'turn-1',
            state,
            ...(state === 'completed' ? { outcome: 'success' as const } : {}),
            userItemId: agentJournalSubmissionKey(clientMessageId)
          },
          options: { turnScope: { kind: 'thread' }, fence: 1 }
        },
        clock++
      )
    )
  }

  const server = new AgentHookServer()
  const sessions = new Map([
    [
      sessionId,
      {
        params: { provider, location },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: harness journal stub satisfies status-feed publish
        journal: { reads, cursor: () => journalHead(db, sessionId) } as never
      }
    ]
  ])
  const statusFeed = createStructuredAgentSessionHostStatusFeed({
    sessions,
    now: () => clock,
    currentWork: async () => null,
    deps: () => ({
      store: EMPTY_STATUS_FEED_STORE,
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      statusSink: {
        publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
        forget: (subject) => server.dropStructuredStatus(subject),
        publishChildWork: (subject, evidence, p, authority) =>
          server.structuredChildWork.ingest(subject, evidence, p, authority),
        readChildWork: (subject) => server.structuredChildWork.views(subject),
        readChildWorkRecords: (subject) => server.structuredChildWork.records(subject),
        readChildWorkHandles: (subject) => server.structuredChildWork.handles(subject),
        readCommandDetail: (subject, childWorkId) =>
          server.structuredChildWork.commandDetail(subject, childWorkId)
      }
    })
  })

  let emitCompletion: (event: {
    type: string
    completion?: { sessionId: string }
  }) => void = () => {}
  let emitSub: (event: Record<string, unknown>) => void = () => {}

  const host = {
    subscribeTurnCompletions: (listener: { emit: typeof emitCompletion }) => {
      emitCompletion = listener.emit
      return () => {}
    },
    subscribe: async (listener: { emit: typeof emitSub }) => {
      emitSub = listener.emit
      return () => {}
    },
    currentWork: async () => null,
    reads: {
      readBackgroundWork: (id: string) => {
        const summary = statusFeed.backgroundWork.read(id)
        if (summary.blocking) {
          opts?.onReadBackgroundWork?.()
        }
        return summary
      },
      subscribeBackgroundWork: statusFeed.backgroundWork.subscribe
    },
    journalReads: async () => reads
  }

  return {
    host,
    sessionId,
    statusFeed,
    send: { sessionId, clientMessageId, fingerprint },
    publishChildWork: (evidence: AgentChildWorkEvidence[]) =>
      statusFeed.publishChildWork(sessionId, evidence),
    writeTurn,
    emitSub: (event: Record<string, unknown>) => emitSub(event),
    notifyTurnEnd: () => emitCompletion({ type: 'completion', completion: { sessionId } })
  }
}

describe('background-work watch race guards, stalled delivery lane, and Claude-only gating', () => {
  it('Race 1A: settles when a short child clears right after readRunTurn samples with zero UI frames', async () => {
    vi.useFakeTimers()
    let readCalls = 0
    const dropped = createWatchHarness('claude', {
      onReadBackgroundWork: () => {
        readCalls += 1
        // The run looks before and after reading the chat; clear after the second look.
        if (readCalls === 2) {
          dropped.publishChildWork([endedEdge('child-1a-drop')])
        }
      }
    })
    dropped.writeTurn('running')
    let dropSettled = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const dropPromise = watchBotTurnEnds(dropped.host as never, { waitForBackgroundWork: true })
      .next(dropped.send)
      .finally(() => (dropSettled = true))
    await vi.advanceTimersByTimeAsync(0)
    dropped.emitSub({ type: 'snapshot', page: { backgroundTasks: null }, backgroundTasks: null })
    await vi.advanceTimersByTimeAsync(500)

    dropped.publishChildWork([liveEdge('child-1a-drop')])
    dropped.writeTurn('completed', 'Turn 1 finished before coalesced drop.')
    dropped.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(0)
    expect(dropSettled).toBe(true)
    expect(await dropPromise).toEqual({
      outcome: 'success',
      message: 'Turn 1 finished before coalesced drop.'
    })
  })

  it('Race 1B: settles when child work clears in the microtask gap before entering wait', async () => {
    vi.useFakeTimers()
    let readCalls = 0
    const h = createWatchHarness('claude', {
      onReadBackgroundWork: () => {
        readCalls += 1
        // The run looks before and after reading the chat; clear after the second look.
        if (readCalls === 2) {
          queueMicrotask(() => h.publishChildWork([endedEdge('child-1b')]))
        }
      }
    })
    h.writeTurn('running')
    let settled = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const endedPromise = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true })
      .next(h.send)
      .finally(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)

    h.publishChildWork([liveEdge('child-1b')])
    h.writeTurn('completed', 'Turn 1 finished before microtask clear.')
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(true)
    expect(await endedPromise).toEqual({
      outcome: 'success',
      message: 'Turn 1 finished before microtask clear.'
    })
  })

  it('stalled delivery lane: settles immediately when a live child clears later with zero backgroundTasks frames and no wake turn', async () => {
    vi.useFakeTimers()
    const h = createWatchHarness('claude')
    h.writeTurn('running')
    let settled = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const endedPromise = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true })
      .next(h.send)
      .finally(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)

    // Child is live when wait begins and remains live past any initial re-check; subscriber lane emits 0 frames.
    h.publishChildWork([liveEdge('child-stalled-lane')])
    h.writeTurn('completed', 'Turn 1 finished while lane is stalled.')
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(settled).toBe(false)

    // Child later ends (or host forgets the subject) with zero backgroundTasks frames and no wake turn.
    h.publishChildWork([endedEdge('child-stalled-lane')])
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(true)
    expect(await endedPromise).toEqual({
      outcome: 'success',
      message: 'Turn 1 finished while lane is stalled.'
    })

    // Also verify forget() clears and settles immediately with zero UI frames.
    const forgotten = createWatchHarness('claude')
    forgotten.writeTurn('running')
    let forgetSettled = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const forgetPromise = watchBotTurnEnds(forgotten.host as never, {
      waitForBackgroundWork: true
    })
      .next(forgotten.send)
      .finally(() => (forgetSettled = true))
    await vi.advanceTimersByTimeAsync(0)
    forgotten.publishChildWork([liveEdge('child-forget')])
    forgotten.writeTurn('completed', 'Turn 1 finished before host forget.')
    forgotten.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(forgetSettled).toBe(false)

    forgotten.statusFeed.forget(forgotten.sessionId)
    await vi.advanceTimersByTimeAsync(0)
    expect(forgetSettled).toBe(true)
    expect(await forgetPromise).toEqual({
      outcome: 'success',
      message: 'Turn 1 finished before host forget.'
    })
  })

  it('does not hold non-Claude automation runs when background shells stay live', async () => {
    vi.useFakeTimers()
    for (const provider of ['acp', 'codex'] as const) {
      const h = createWatchHarness(provider)
      h.publishChildWork([liveEdge(`shell-${provider}`, 'command')])
      h.writeTurn('completed', `Finished ${provider} turn with background shell.`)
      let settled = false
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
      const ended = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true })
        .next(h.send)
        .finally(() => (settled = true))
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(true)
      expect(await ended).toEqual({
        outcome: 'success',
        message: `Finished ${provider} turn with background shell.`
      })
    }
  })
})
