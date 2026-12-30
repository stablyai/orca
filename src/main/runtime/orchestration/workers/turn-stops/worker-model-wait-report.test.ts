import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionFailureSentence } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { makeStructuredAgentStatusSubject } from '../../../../../shared/agent-status/contracts/agent-status-subject'
import { ANTIGRAVITY_ACP_DIALECT } from '../../../../acp/acp-dialects/antigravity-dialect'
import { AcpLiveChildWork } from '../../../../acp/journal/acp-live-child-work'
import { AcpTimelineTranslator } from '../../../../acp/timeline/acp-timeline-translator'
import { AgentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { ChatWorkerModelWait, type ChatModelWaitJournal } from './chat-worker-model-wait'
import { backgroundWaitReportDeps } from './worker-background-wait-rows'
import { modelWaitLastSeenLine } from './worker-model-wait-report'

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
      journal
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
})

describe('Antigravity in-turn background command stall watch', () => {
  function startAntigravityWorker() {
    const db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'build',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const task = db.tasks.createTask({ spec: 'build', runId: run.id })
    createRootDispatch(db, task.id, formatOrcaSessionAddress(SESSION))

    const server = new AgentHookServer()
    const subject = makeStructuredAgentStatusSubject(
      {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'wt-1',
        workspaceKind: 'git-worktree'
      },
      SESSION
    )
    server.ingestStructuredStatus(
      {
        sessionId: SESSION,
        workspaceId: 'wt-1',
        agent: 'antigravity',
        status: 'working',
        latestPrompt: '',
        hostExecutionOwned: true,
        updatedAt: Date.now()
      },
      subject
    )

    const translator = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT
    })
    const childWork = new AcpLiveChildWork(
      () => ({ subagents: false, backgroundTasks: false }),
      (taskId) => translator.backgroundTasks.hidesFromChildWork(taskId)
    )
    const ingest = (events: ReturnType<AcpTimelineTranslator['notification']>, at: number) => {
      for (const event of events) {
        const evidence = childWork.tasks(event, at)
        if (evidence.length > 0) {
          server.structuredChildWork.ingest(subject, evidence, 'antigravity')
        }
      }
    }
    const startBackgroundCommand = (toolCallId: string, at: number) => {
      ingest(
        translator.notification(
          'session/update',
          {
            sessionId: SESSION,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId,
              name: 'run_command',
              kind: 'execute',
              status: 'in_progress',
              title: 'sleep 600',
              rawInput: { CommandLine: 'sleep 600', WaitMsBeforeAsync: 500 }
            }
          },
          at
        ),
        at
      )
      ingest(
        translator.notification(
          'session/update',
          {
            sessionId: SESSION,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Waiting.' }
            }
          },
          at + 500
        ),
        at + 500
      )
    }

    const waitDeps = backgroundWaitReportDeps(server)
    const feed: { onItems?: Parameters<ChatModelWaitJournal['observe']>[1] } = {}
    const watch = new ChatWorkerModelWait(
      {
        getDb: () => db,
        notify: () => {},
        isWaitingForMail: () => false,
        ...waitDeps
      },
      {
        observe: (_session, listener) => {
          feed.onItems = listener
          return () => {}
        }
      }
    )
    onTestFinished(() => {
      watch.dispose()
      db.close()
    })

    translator.openPrompt('prompt-1', Date.now())
    watch.observe(SESSION, 'working')
    feed.onItems?.([
      {
        itemId: 'turn-1',
        sequence: 1,
        revision: 1,
        observedAt: Date.now(),
        body: { kind: 'turn', turnId: 'turn-1', state: 'running' }
      }
    ])
    return {
      chatRunsInTurnBackgroundCommand: () => waitDeps.chatRunsInTurnBackgroundCommand!(SESSION),
      mail: () => db.runDeliveries.getUnreadRunMailbox(run.id, 100, ['escalation']),
      startBackgroundCommand,
      settleStoppedTasks: (at: number, notStartedAfter?: number) => {
        const updates = translator.backgroundTasks.settleAllInTurn('idle', at, notStartedAfter)
        ingest(translator.backgroundTasks.translate(updates, { thread: SESSION }, at), at)
      }
    }
  }

  it('keeps the 60-minute hold while a live Antigravity background command is still running', async () => {
    const h = startAntigravityWorker()
    h.startBackgroundCommand('call_live', Date.now())
    expect(h.chatRunsInTurnBackgroundCommand()).toBe(true)
    await vi.advanceTimersByTimeAsync(60 * MINUTE - 1)
    expect(h.mail()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.mail()).toHaveLength(1)
  })

  it('reports after 10 minutes once stopped background tasks are settled', async () => {
    const h = startAntigravityWorker()
    h.startBackgroundCommand('call_stopped', Date.now())
    expect(h.chatRunsInTurnBackgroundCommand()).toBe(true)
    h.settleStoppedTasks(Date.now() + 1_000)
    expect(h.chatRunsInTurnBackgroundCommand()).toBe(false)
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(h.mail()).toHaveLength(1)
  })

  it('keeps tracking a new background command started after the notice timestamp', async () => {
    const h = startAntigravityWorker()
    const before = Date.now()
    h.startBackgroundCommand('call_old', before)
    const noticeAt = before + 1_000
    h.startBackgroundCommand('call_new', noticeAt + 1_000)
    h.settleStoppedTasks(noticeAt + 2_000, noticeAt)
    expect(h.chatRunsInTurnBackgroundCommand()).toBe(true)
    await vi.advanceTimersByTimeAsync(30 * MINUTE)
    expect(h.mail()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(30 * MINUTE)
    expect(h.mail()).toHaveLength(1)
  })
})
