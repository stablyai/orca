import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAntigravityChildSessionObserver } from '../../../../antigravity/subagents/antigravity-child-session-observer'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionFailureSentence } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { ChatWorkerModelWait, type ChatModelWaitJournal } from './chat-worker-model-wait'
import { modelWaitLastSeenLine } from './worker-model-wait-report'
import { readWorkerModelWaitStall } from './worker-model-wait-stalls'
import { noteCodexPlannedSleep } from '../../../../codex/structured/turns/codex-planned-sleep'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../../../../agent-hooks/server/agent-hook-server'

const SESSION = testOrcaSessionId('5d2b8c41-7e6a-4f13-9b0d-2c4e6a8f1b37')
const MINUTE = 60_000
// Synthetic only.
const CAPABILITY = `dcap_${'a1B2'.repeat(8)}`
const KEY = `sk-ant-api03-${'x9Y8'.repeat(16)}`
// The notice's line limit, written out so the test does not borrow the code under test.
const LAST_SEEN_MAX_CHARS = 300

/** The body's retry-words field, cut at its label and at the sentence the notice ends with. */
function lastSeenField(body: string): string | undefined {
  return /Last seen: (.*?) It is still /u.exec(body)?.[1]
}

/** Both redaction markers and the kept sentinel; no raw credential, nothing past the cap. */
function expectOnlySanitized(texts: readonly string[], inside: string, past: string): void {
  for (const text of texts) {
    expect(text).toContain('[redacted:anthropic-key]')
    expect(text).toContain('[dispatch capability redacted]')
    expect(text).toContain(inside)
    expect(text).not.toContain(KEY)
    expect(text).not.toContain(CAPABILITY)
    expect(text).not.toContain(past)
    expect(text).not.toContain('overflow')
    expect(text).not.toContain('\\n')
    expect(text).not.toContain('\\t')
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
})

describe('the model-wait notice', () => {
  it('never copies a capability or credential from the worker screen into coordinator mail', () => {
    const line = modelWaitLastSeenLine(`  export ORCA_DISPATCH=${CAPABILITY}\n  KEY=${KEY}  `)
    expect(line).not.toContain(CAPABILITY)
    expect(line).not.toContain(KEY)
    expect(line).not.toContain('\n')
  })

  it('keeps a chat worker’s retry words, redacted, folded and then capped, in both notices', async () => {
    const db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'ship',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const handle = formatOrcaSessionAddress(SESSION)
    const taskId = db.tasks.createTask({ spec: 'work', runId: run.id }).id
    const dispatchId = createRootDispatch(db, taskId, handle).id
    // Credentials and repeated whitespace early; one sentinel just inside the 300-character line
    // the notice keeps, one just past it, and a long tail after that.
    const head = 'Claude is retrying: overloaded'
    const raw = `${head}\n    token ${KEY}\t\t for   ${CAPABILITY}.`
    const redactedHead = `${head} token [redacted:anthropic-key] for [dispatch capability redacted].`
    const inside = 'SENTINEL_INSIDE_p3Nv'
    const past = 'SENTINEL_PAST_j8Tb'
    const tail = ` ${'overflow'.repeat(200)}`
    const kept = LAST_SEEN_MAX_CHARS - 1
    const fill = 'x'.repeat(kept - redactedHead.length - 1 - inside.length)
    const words = `${raw} ${fill}${inside} ${past}${tail}`
    const expected = `${redactedHead} ${fill}${inside}\u2026`
    expect(expected).toHaveLength(LAST_SEEN_MAX_CHARS)
    // Capping before redacting or folding would keep neither the same line nor the inside sentinel.
    expect(words.slice(0, kept)).not.toContain(inside)

    const body: AgentJournalItemBody = {
      kind: 'status',
      tone: 'warning',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: inject hostile saved retry text to exercise redaction after the read.
      text: words as AgentSessionFailureSentence,
      failure: { kind: 'providerRetrying' }
    }
    const feed: { onItems?: Parameters<ChatModelWaitJournal['observe']>[1] } = {}
    const journal: ChatModelWaitJournal = {
      observe: (_sessionId, listener) => {
        feed.onItems = listener
        return () => {}
      }
    }
    const wakes: { handle: string; type: string }[] = []
    const watch = new ChatWorkerModelWait(
      {
        getDb: () => db,
        notify: (to, type) => {
          wakes.push({ handle: to, type })
        },
        isWaitingForMail: () => false
      },
      journal,
      undefined,
      Date.now
    )
    watch.observe(SESSION, 'working')
    feed.onItems?.([{ itemId: 'retry-1', body, revision: 1, sequence: 1, observedAt: Date.now() }])
    await vi.advanceTimersByTimeAsync(0)

    const mail = () => db.runDeliveries.getUnreadRunMailbox(run.id, 100, ['escalation', 'status'])
    // The retry is recorded passively on the dispatch without inserting mail or waking the coordinator.
    expect(mail()).toHaveLength(0)
    expect(wakes).toEqual([])
    const dispatchRow = db.dispatches.getDispatchContextById(dispatchId)
    expect(dispatchRow?.progress_note).toBe(`Retrying the model API: ${expected}`)
    expect(dispatchRow?.progress_updated_at).toEqual(expect.any(String))
    expectOnlySanitized([dispatchRow?.progress_note ?? ''], inside, past)

    // Ten quiet minutes later the wait itself goes up as a waking escalation, with the same retry line.
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    const later = mail()
    expect(later).toHaveLength(1)
    const [waiting] = later
    if (!waiting) {
      throw new Error('no waiting notice')
    }
    expect(waiting).toMatchObject({ from_handle: handle, type: 'escalation', priority: 'high' })
    expect(wakes).toEqual([{ handle: `run:${run.id}`, type: 'escalation' }])
    expect(JSON.parse(waiting.payload ?? '{}')).toEqual({
      taskId,
      dispatchId,
      handle,
      modelWait: 'waiting',
      lastSeen: expected
    })
    expect(lastSeenField(waiting.body)).toBe(expected)
    expect(waiting.body).toContain('10 min')
    expectOnlySanitized([waiting.body, waiting.payload ?? ''], inside, past)

    watch.dispose()
    db.close()
  })

  it('reports a Codex worker that hangs after its planned sleep 10 minutes from its wake', async () => {
    const db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'ship',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const taskId = db.tasks.createTask({ spec: 'work', runId: run.id }).id
    const dispatchId = createRootDispatch(db, taskId, formatOrcaSessionAddress(SESSION)).id
    let onItems: Parameters<ChatModelWaitJournal['observe']>[1] | undefined
    const codex: Parameters<typeof noteCodexPlannedSleep>[0] = {
      threadId: 'thread',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the relay's replay state is read.
      connection: {} as never
    }
    const codexItem = (method: string, item: object) =>
      noteCodexPlannedSleep(codex, {
        type: 'notification',
        sessionId: SESSION,
        threadId: 'thread',
        method,
        params: { item }
      })
    const sleep = (minutes: number) => ({ id: 's', type: 'sleep', durationMs: minutes * MINUTE })
    const watch = new ChatWorkerModelWait(
      {
        getDb: () => db,
        notify: () => {},
        isWaitingForMail: () => false,
        chatSleepingUntil: () => codex.sleepingUntil
      },
      {
        observe: (_sessionId, listener) => {
          onItems = listener
          return () => {}
        }
      },
      undefined,
      Date.now
    )
    const mail = () => db.runDeliveries.getUnreadRunMailbox(run.id, 100, ['escalation'])
    const startedAt = Date.now()
    const minute = (at: number) => vi.advanceTimersByTimeAsync(startedAt + at * MINUTE - Date.now())
    watch.observe(SESSION, 'working')
    await minute(10.1)
    expect(mail()).toHaveLength(1)
    expect(readWorkerModelWaitStall(dispatchId)).toBeDefined()

    await minute(11)
    codexItem('item/started', sleep(1))
    await minute(20.1)
    expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()

    await minute(21)
    codexItem('item/started', sleep(30))
    await minute(23)
    const body: AgentJournalItemBody = {
      kind: 'status',
      tone: 'warning',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a saved retry sentence.
      text: 'Codex is retrying: overloaded' as AgentSessionFailureSentence,
      failure: { kind: 'providerRetrying' }
    }
    onItems?.([{ itemId: 'retry-1', body, revision: 1, sequence: 1, observedAt: Date.now() }])
    await minute(33)
    codexItem('item/completed', sleep(30))
    await minute(34)
    codexItem('item/started', { id: 'c', type: 'contextCompaction' })
    await minute(42.9)
    expect(mail()).toHaveLength(1)
    await minute(43.1)
    expect(mail()).toHaveLength(2)
    expect(lastSeenField(mail()[1]?.body ?? '')).toBe('Codex is retrying: overloaded.')

    watch.dispose()
    db.close()
  })

  it('holds while an Antigravity helper runs a background command and alerts 10 minutes after it ends', async () => {
    const brain = mkdtempSync(join(tmpdir(), 'orca-agy-wait-'))
    const db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'ship',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const taskId = db.tasks.createTask({ spec: 'work', runId: run.id }).id
    createRootDispatch(db, taskId, formatOrcaSessionAddress(SESSION))
    const log = (id: string) => {
      const dir = join(brain, id, '.system_generated', 'logs')
      mkdirSync(dir, { recursive: true })
      const file = join(dir, 'transcript.jsonl')
      writeFileSync(file, '')
      return file
    }
    const write = (file: string, entries: object[]) =>
      appendFileSync(file, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`)
    const parentLog = log('parent')
    const childLog = log('child')
    let parentTurnOpen = true
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: 'parent',
        isParentTurnOpen: () => parentTurnOpen,
        emit: () => {},
        now: () => Date.now()
      },
      { brainDir: brain }
    )!
    const watch = new ChatWorkerModelWait(
      {
        getDb: () => db,
        notify: () => {},
        isWaitingForMail: () => false,
        chatRunsInTurnBackgroundCommand: () =>
          observer.helperBackgroundCommand?.().running === true,
        chatSleepingUntil: () => observer.helperBackgroundCommand?.().endedAt
      },
      { observe: () => () => {} },
      undefined,
      Date.now
    )
    try {
      await observer.readyForTest
      write(parentLog, [
        { type: 'GENERIC', content: 'Created the following subagent:\n{"conversationId":"child"}' }
      ])
      write(childLog, [
        {
          type: 'PLANNER_RESPONSE',
          step_index: 1,
          status: 'DONE',
          tool_calls: [{ name: 'run_command', args: {} }]
        },
        {
          type: 'GENERIC',
          step_index: 2,
          status: 'RUNNING',
          content: 'Tool is running as a background task with task id: child/task-2'
        }
      ])
      await observer.flushForTest!()
      const mail = () => db.runDeliveries.getUnreadRunMailbox(run.id, 100, ['escalation'])
      const startedAt = Date.now()
      const minute = (at: number) =>
        vi.advanceTimersByTimeAsync(startedAt + at * MINUTE - Date.now())

      watch.observe(SESSION, 'working')
      await minute(19.5)
      expect(mail()).toHaveLength(0)

      write(childLog, [
        {
          type: 'SYSTEM_MESSAGE',
          content: '[Message] sender=child/task-2 content=finished with result: ok'
        }
      ])
      await observer.flushForTest!()
      await minute(20.1)
      expect(mail()).toHaveLength(0)
      await minute(29.6)
      expect(mail()).toHaveLength(1)

      write(childLog, [
        {
          type: 'GENERIC',
          step_index: 4,
          status: 'RUNNING',
          content: 'Tool is running as a background task with task id: child/task-4'
        }
      ])
      await observer.flushForTest!()
      expect(observer.helperBackgroundCommand?.().running).toBe(true)
      parentTurnOpen = false
      expect(observer.helperBackgroundCommand?.().running).toBe(false)
    } finally {
      observer.dispose()
      watch.dispose()
      db.close()
      rmSync(brain, { recursive: true, force: true })
    }
  })

  it('never moves a chat worker whose agent keeps retrying a busy provider outside its journal', async () => {
    const db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'ship',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const taskId = db.tasks.createTask({ spec: 'work', runId: run.id }).id
    createRootDispatch(db, taskId, formatOrcaSessionAddress(SESSION))
    const retries: { onRetry?: () => void } = {}
    const journal: ChatModelWaitJournal = {
      observe: (_sessionId, _onItems, onSeed) => {
        onSeed('ready')
        return () => {}
      },
      observeRetries: (_sessionId, onRetry) => {
        retries.onRetry = onRetry
        return () => {}
      }
    }
    const agentFallback = vi.fn(() => true)
    const watch = new ChatWorkerModelWait(
      { getDb: () => db, notify: () => {}, isWaitingForMail: () => false, agentFallback },
      journal,
      undefined,
      Date.now
    )
    watch.observe(SESSION, 'working')
    for (let minute = 0; minute < 30; minute += 5) {
      await vi.advanceTimersByTimeAsync(5 * MINUTE)
      retries.onRetry?.()
    }
    expect(agentFallback).not.toHaveBeenCalled()
    expect(db.runDeliveries.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(0)
    watch.dispose()
    db.close()
  })

  it('tells the coordinator of a silent worker whose tool scan failed, but never moves it as hung', async () => {
    const db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'ship',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const handle = formatOrcaSessionAddress(SESSION)
    const taskId = db.tasks.createTask({ spec: 'work', runId: run.id }).id
    createRootDispatch(db, taskId, handle)
    const journal: ChatModelWaitJournal = {
      observe: (_sessionId, _onItems, onSeed) => {
        onSeed('incomplete')
        return () => {}
      }
    }
    const agentFallback = vi.fn(() => true)
    const watch = new ChatWorkerModelWait(
      { getDb: () => db, notify: () => {}, isWaitingForMail: () => false, agentFallback },
      journal,
      undefined,
      Date.now
    )
    watch.observe(SESSION, 'working')
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(agentFallback).not.toHaveBeenCalled()
    const mail = db.runDeliveries.getUnreadRunMailbox(run.id, 100, ['escalation'])
    expect(mail.map((row) => JSON.parse(row.payload ?? '{}').modelWait)).toEqual(['waiting'])
    watch.dispose()
    db.close()
  })

  it.each([
    ['when the journal reattached', false],
    ['in a scan that failed before a new turn began', true]
  ])('never moves a chat worker whose child agent’s tool was running %s', async (_name, fails) => {
    const db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'ship',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const taskId = db.tasks.createTask({ spec: 'work', runId: run.id }).id
    createRootDispatch(db, taskId, formatOrcaSessionAddress(SESSION))
    const turn: AgentJournalRenderItem = {
      itemId: 'turn',
      revision: 1,
      sequence: 1,
      observedAt: 0,
      body: { kind: 'turn', turnId: 't1', state: 'running', startedAt: 0 },
      turnScope: { kind: 'thread' }
    }
    const childTool: AgentJournalRenderItem = {
      itemId: 'child-tool',
      revision: 1,
      sequence: 2,
      observedAt: 0,
      agentId: 'child-1',
      body: { kind: 'tool-call', name: 'bash', state: 'running', input: {} },
      turnScope: { kind: 'turn', turnItemId: 'child-turn' }
    }
    let failing = fails
    const journal = {
      reads: {
        runningTurn: async () => ({ item: turn }),
        visitItems: async (
          _options: unknown,
          visit: (id: string, sequence: number, body: unknown, at: unknown, item: unknown) => void
        ) => {
          if (failing) {
            throw new Error('database is locked')
          }
          visit(childTool.itemId, childTool.sequence, childTool.body, undefined, childTool)
        },
        item: async () => undefined
      }
    }
    let publish: (event: unknown) => void = () => {}
    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the journal watch reads only these host calls.
      {
        deps: {},
        observeRetries: () => () => {},
        observeConversationPublications: (
          _id: string,
          sink: { next: (event: unknown) => void }
        ) => {
          publish = sink.next
          return () => {}
        }
      } as never
    )
    const agentFallback = vi.fn(() => true)
    const watch = new ChatWorkerModelWait(
      {
        getDb: () => db,
        notify: () => {},
        isWaitingForMail: () => false,
        agentFallback
      },
      undefined,
      undefined,
      Date.now
    )
    watch.observe(SESSION, 'working')
    publish({ kind: 'reset', journal })
    await vi.advanceTimersByTimeAsync(MINUTE)
    if (fails) {
      failing = false
      publish({ kind: 'commit', journal, commit: { publication: { items: [turn] } } })
    }
    await vi.advanceTimersByTimeAsync(30 * MINUTE)
    expect(agentFallback).not.toHaveBeenCalled()
    const mail = db.runDeliveries.getUnreadRunMailbox(run.id, 100, ['escalation'])
    expect(mail.map((row) => JSON.parse(row.payload ?? '{}').modelWait)).toEqual(['tool-quiet'])
    watch.dispose()
    db.close()
  })

  it('never moves a chat worker the moment its child agent’s quiet tool finishes', async () => {
    const db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'ship',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const taskId = db.tasks.createTask({ spec: 'work', runId: run.id }).id
    createRootDispatch(db, taskId, formatOrcaSessionAddress(SESSION))
    const feed: { onItems?: Parameters<ChatModelWaitJournal['observe']>[1] } = {}
    const journal: ChatModelWaitJournal = {
      observe: (_sessionId, onItems, onSeed) => {
        feed.onItems = onItems
        onSeed('ready')
        return () => {}
      }
    }
    const childTool = (state: 'running' | 'completed'): AgentJournalRenderItem => ({
      itemId: 'child-tool',
      revision: state === 'running' ? 1 : 2,
      sequence: 2,
      observedAt: Date.now(),
      agentId: 'child-1',
      body: { kind: 'tool-call', name: 'bash', state, input: {} },
      turnScope: { kind: 'turn', turnItemId: 'child-turn' }
    })
    const agentFallback = vi.fn(() => true)
    const watch = new ChatWorkerModelWait(
      { getDb: () => db, notify: () => {}, isWaitingForMail: () => false, agentFallback },
      journal,
      undefined,
      Date.now
    )
    watch.observe(SESSION, 'working')
    feed.onItems?.([
      {
        itemId: 'turn',
        revision: 1,
        sequence: 1,
        observedAt: Date.now(),
        body: { kind: 'turn', turnId: 't1', state: 'running', startedAt: Date.now() },
        turnScope: { kind: 'thread' }
      },
      childTool('running')
    ])
    await vi.advanceTimersByTimeAsync(12 * MINUTE)
    feed.onItems?.([childTool('completed')])
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(agentFallback).not.toHaveBeenCalled()
    expect(db.runDeliveries.getUnreadRunMailbox(run.id, 100, ['escalation'])).toHaveLength(0)
    watch.dispose()
    db.close()
  })
})
