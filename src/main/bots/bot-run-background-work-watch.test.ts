import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/journal-domain-dispatch'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/journal-domain-item'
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
import type { AgentChildWorkView } from '../../shared/agent-status/child-work/agent-status-child-work-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { claudeTurnLifecycleIdentity } from '../claude/structured/turns/claude-turn-lifecycle-item'
import { watchBotTurnEnds } from './bot-run-turn-watch'

const NOW = 1_750_000_000_000
const EMPTY_BATCH = { items: [], submissions: [], removedItemIds: [] }
const cleanups: (() => void)[] = []

afterEach(() => {
  vi.useRealTimers()
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

const liveChild = (id: string, kind: AgentChildWorkView['kind'] = 'agent'): AgentChildWorkView => ({
  id,
  providerId: id,
  kind,
  state: 'working',
  membership: 'live',
  firstObservedAt: NOW,
  observedAt: NOW,
  stoppable: true,
  invocation: { invocationId: `toolu_${id}`, generation: 1 }
})

function createWatchHarness(
  agent: 'claude' | 'opencode2' | 'codex',
  opts?: { onReadChildWork?: () => void }
) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-bg-watch-'))
  const db = new Database(join(dir, 'journal.sqlite'))
  cleanups.push(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  const sessionId = `chat-${agent}-1`
  const epoch = 'e1'
  const target = { sessionId, epoch, ownerToken: 'owner-1' }
  const turnIdentity = claudeTurnLifecycleIdentity(`provider-${agent}-1`, 'turn-1')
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
          agent,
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
          providerIdentity: { provider: 'claude', sessionId: `provider-${agent}-1`, uuid: 'u-1' },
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
            identity: { provider: 'claude', sessionId: `provider-${agent}-1`, uuid: 'a-1' },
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

  const liveChildren = new Map<string, AgentChildWorkView>()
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
    sessionAgent: () => agent,
    reads: {
      readChildWork: () => {
        const snapshot = [...liveChildren.values()]
        opts?.onReadChildWork?.()
        return snapshot
      }
    },
    journalReads: async () => reads
  }

  return {
    host,
    send: { sessionId, clientMessageId, fingerprint },
    liveChildren,
    writeTurn,
    emitSub: (event: Record<string, unknown>) => emitSub(event),
    notifyTurnEnd: () => emitCompletion({ type: 'completion', completion: { sessionId } })
  }
}

describe('background-work watch race guards and Claude-only gating', () => {
  it('Race 1A: settles when lastBgBlocking is seeded false and a child clears without a prior start frame', async () => {
    vi.useFakeTimers()

    // 1. Coalesced lane drop: child clears right after readRunTurn samples readChildWork, with 0 frames emitted.
    let dropReads = 0
    const dropped = createWatchHarness('claude', {
      onReadChildWork: () => {
        dropReads += 1
        if (dropReads === 1) {
          dropped.liveChildren.clear()
        }
      }
    })
    dropped.writeTurn('running')
    let dropSettled = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const dropPromise = watchBotTurnEnds(dropped.host as never, {
      waitForBackgroundWork: true
    })
      .next(dropped.send)
      .finally(() => (dropSettled = true))
    await vi.advanceTimersByTimeAsync(0)
    dropped.emitSub({ type: 'snapshot', page: { backgroundTasks: null }, backgroundTasks: null })
    await vi.advanceTimersByTimeAsync(500)

    dropped.liveChildren.set('child-1a-drop', liveChild('child-1a-drop'))
    dropped.writeTurn('completed', 'Turn 1 finished before coalesced drop.')
    dropped.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(500)
    expect(dropSettled).toBe(true)
    expect(await dropPromise).toEqual({
      outcome: 'success',
      message: 'Turn 1 finished before coalesced drop.'
    })

    // 2. Stale lastBgBlocking=false: child stays live into wait, then emits backgroundTasks: null later.
    const delayed = createWatchHarness('claude')
    delayed.writeTurn('running')
    let delayedSettled = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const delayedPromise = watchBotTurnEnds(delayed.host as never, {
      waitForBackgroundWork: true
    })
      .next(delayed.send)
      .finally(() => (delayedSettled = true))
    await vi.advanceTimersByTimeAsync(0)
    delayed.emitSub({ type: 'snapshot', page: { backgroundTasks: null }, backgroundTasks: null })
    await vi.advanceTimersByTimeAsync(500)

    delayed.liveChildren.set('child-1a-late', liveChild('child-1a-late'))
    delayed.writeTurn('completed', 'Turn 1 finished before late clear.')
    delayed.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(500)
    expect(delayedSettled).toBe(false)

    delayed.liveChildren.clear()
    delayed.emitSub({ type: 'batch', batch: EMPTY_BATCH, backgroundTasks: null })
    await vi.advanceTimersByTimeAsync(500)
    expect(delayedSettled).toBe(true)
    expect(await delayedPromise).toEqual({
      outcome: 'success',
      message: 'Turn 1 finished before late clear.'
    })
  })

  it('Race 1B: settles when backgroundTasks null arrives in the microtask gap before entering wait', async () => {
    vi.useFakeTimers()
    let readCalls = 0
    const h = createWatchHarness('claude', {
      onReadChildWork: () => {
        readCalls += 1
        if (readCalls === 1) {
          queueMicrotask(() => {
            h.liveChildren.clear()
            h.emitSub({ type: 'batch', batch: EMPTY_BATCH, backgroundTasks: null })
          })
        }
      }
    })
    h.writeTurn('running')
    let settled = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const endedPromise = watchBotTurnEnds(h.host as never, {
      waitForBackgroundWork: true
    })
      .next(h.send)
      .finally(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)

    const child = liveChild('child-1b')
    h.liveChildren.set(child.id, child)
    h.emitSub({
      type: 'batch',
      batch: EMPTY_BATCH,
      backgroundTasks: { state: 'monitoring', children: [child] }
    })
    await vi.advanceTimersByTimeAsync(500)

    h.writeTurn('completed', 'Turn 1 finished before microtask clear.')
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(500)
    expect(settled).toBe(true)
    expect(await endedPromise).toEqual({
      outcome: 'success',
      message: 'Turn 1 finished before microtask clear.'
    })
  })

  it('does not hold non-Claude automation runs when background shells stay live', async () => {
    vi.useFakeTimers()
    for (const agent of ['opencode2', 'codex'] as const) {
      const h = createWatchHarness(agent)
      h.liveChildren.set(`shell-${agent}`, liveChild(`shell-${agent}`, 'command'))
      h.writeTurn('completed', `Finished ${agent} turn with background shell.`)
      let settled = false
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
      const ended = watchBotTurnEnds(h.host as never, {
        waitForBackgroundWork: true
      })
        .next(h.send)
        .finally(() => (settled = true))
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(true)
      expect(await ended).toEqual({
        outcome: 'success',
        message: `Finished ${agent} turn with background shell.`
      })
    }
  })
})
