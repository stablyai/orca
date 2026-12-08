import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { ChatWorkerModelWait, type ChatModelWaitJournal } from './chat-worker-model-wait'
import type { WorkerWakeabilityCheck } from './worker-wake-delivery'

const SESSION = testOrcaSessionId('44444444-4444-4444-8444-444444444444')
const MINUTE = 60_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(1_700_000_000_000)
})
afterEach(() => {
  vi.useRealTimers()
})

function harness(
  options: {
    agent?: string
    checkWorkerWakeability?: WorkerWakeabilityCheck
    isWaitingForMail?: () => boolean
    isWaitingForQuestion?: () => boolean
  } = {}
) {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'open-turn deadlines',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_c:11111111-1111-4111-8111-111111111111'
  })
  const dispatchId = createRootDispatch(
    db,
    db.createTask({ spec: 'work', runId: run.id }).id,
    formatOrcaSessionAddress(SESSION)
  ).id
  const feed: {
    onItems?: Parameters<ChatModelWaitJournal['observe']>[1]
    onSeed?: Parameters<ChatModelWaitJournal['observe']>[2]
  } = {}
  const journal: ChatModelWaitJournal = {
    observe: (_id, onItems, onSeed) => {
      feed.onItems = onItems
      feed.onSeed = onSeed
      return () => {
        delete feed.onItems
        delete feed.onSeed
      }
    }
  }
  let seq = 0
  const write = (itemId: string, body: AgentJournalItemBody, observedAt = Date.now()) => {
    feed.onItems?.([{ itemId, body, revision: ++seq, sequence: seq, observedAt }])
  }
  const watch = new ChatWorkerModelWait(
    {
      getDb: () => db,
      notify: () => {},
      isWaitingForMail: () => options.isWaitingForMail?.() ?? false,
      isWaitingForQuestion: options.isWaitingForQuestion,
      readChatAgent: () => options.agent,
      checkWorkerWakeability: options.checkWorkerWakeability
    },
    journal
  )
  onTestFinished(() => {
    watch.dispose()
    db.close()
  })
  watch.observe(SESSION, 'working')
  const workerMail = () =>
    db.db
      .prepare('SELECT from_handle, subject, body FROM messages WHERE to_handle = ? ORDER BY rowid')
      .all(`dispatch:${dispatchId}`)
      .map((row) => ({
        from: String(row.from_handle),
        subject: String(row.subject),
        body: String(row.body)
      }))
  const leadMail = () => db.getUnreadRunMailbox(run.id, 100, ['escalation'])
  return { db, run, dispatchId, watch, feed, write, workerMail, leadMail }
}

describe('open-turn chat worker command deadlines', () => {
  it('sends the 15-min tool-quiet lead note and still wakes the worker at 55 min and every 55 min after, without double-firing', async () => {
    // Silent foreground Bash: 15-min tool-quiet lead note fires once, then 55-min worker wake fires and repeats.
    const silent = harness({ agent: 'claude' })
    silent.write('t1', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: './soak.sh' },
      state: 'running'
    })
    await vi.advanceTimersByTimeAsync(15 * MINUTE)
    expect(silent.leadMail().map((m) => m.subject)).toEqual(['Worker tool has gone quiet'])
    expect(silent.workerMail()).toEqual([])

    // Unrelated reschedule at 20 min must NOT double-fire tool-quiet.
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    silent.watch.observe(SESSION, 'attention')
    silent.watch.observe(SESSION, 'working')
    await vi.advanceTimersByTimeAsync(34 * MINUTE)
    expect(silent.leadMail()).toHaveLength(1)
    expect(silent.workerMail()).toEqual([])

    // 55 min: worker wake still fires; still only 1 tool-quiet lead note.
    await vi.advanceTimersByTimeAsync(1 * MINUTE)
    expect(silent.workerMail()).toEqual([
      expect.objectContaining({
        from: BACKGROUND_WAKE_SENDER,
        subject: 'Command wait reached 55 min'
      })
    ])
    expect(silent.leadMail()).toHaveLength(1)

    // 110 min: repeat 55-min worker wake; still no second lead note.
    await vi.advanceTimersByTimeAsync(55 * MINUTE)
    expect(silent.workerMail()).toHaveLength(2)
    expect(silent.leadMail()).toHaveLength(1)
  })

  it('does not double-fire tool-quiet after a 55-min wake in the same quiet stretch', async () => {
    const periodic = harness({ agent: 'claude' })
    periodic.write('t2', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: './soak.sh' },
      state: 'running'
    })
    for (let m = 10; m <= 50; m += 10) {
      await vi.advanceTimersByTimeAsync(10 * MINUTE)
      periodic.write('t2', {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: './soak.sh' },
        output: { head: `tick ${m}`, byteLength: 8, digest: `d-${m}`, truncated: true },
        state: 'running'
      })
    }
    expect(periodic.leadMail()).toEqual([])
    expect(periodic.workerMail()).toEqual([])

    // 55 min: 1st worker wake fires.
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(periodic.workerMail()).toHaveLength(1)
    expect(periodic.leadMail()).toEqual([])

    // Unrelated reschedule + 20 min silence after the 55-min wake must NOT double-fire tool-quiet.
    await vi.advanceTimersByTimeAsync(1 * MINUTE)
    periodic.watch.observe(SESSION, 'attention')
    periodic.watch.observe(SESSION, 'working')
    await vi.advanceTimersByTimeAsync(20 * MINUTE)
    expect(periodic.leadMail()).toEqual([])

    // 110 min: repeat 55-min worker wake, still zero lead notes.
    await vi.advanceTimersByTimeAsync(34 * MINUTE)
    expect(periodic.workerMail()).toHaveLength(2)
    expect(periodic.leadMail()).toEqual([])
  })

  it('keeps the 15-min tool-quiet note for a foreground dev server while never triggering a deadline wake', async () => {
    const silentDev = harness({ agent: 'codex' })
    silentDev.write('t1', {
      kind: 'tool-call',
      name: 'exec_command',
      input: { command: 'npm run dev' },
      state: 'running'
    })
    await vi.advanceTimersByTimeAsync(15 * MINUTE)
    expect(silentDev.leadMail().map((m) => m.subject)).toEqual(['Worker tool has gone quiet'])
    expect(silentDev.workerMail()).toEqual([])

    await vi.advanceTimersByTimeAsync(105 * MINUTE)
    expect(silentDev.workerMail()).toEqual([])
    expect(silentDev.leadMail()).toHaveLength(1)

    const chattyDev = harness({ agent: 'codex' })
    chattyDev.write('t2', {
      kind: 'tool-call',
      name: 'exec_command',
      input: { command: 'pnpm dev' },
      state: 'running'
    })
    for (let m = 10; m <= 120; m += 10) {
      await vi.advanceTimersByTimeAsync(10 * MINUTE)
      chattyDev.write('t2', {
        kind: 'tool-call',
        name: 'exec_command',
        input: { command: 'pnpm dev' },
        output: { head: `req ${m}`, byteLength: 8, digest: `d-${m}`, truncated: true },
        state: 'running'
      })
    }
    expect(chattyDev.workerMail()).toEqual([])
    expect(chattyDev.leadMail()).toEqual([])

    const agy = harness({ agent: 'antigravity' })
    agy.write('bg1', {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'background-task',
          taskId: 'd1',
          kind: 'command',
          label: 'node server.mjs',
          state: 'working',
          isDaemon: true,
          startedAt: Date.now()
        }
      ]
    })
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(agy.workerMail()).toEqual([])
  })

  it('starts the 10-min model-wait clock at restart when seeding a long-running turn with no tool', async () => {
    const h = harness({ agent: 'claude' })
    const turnStartedAt = Date.now()
    vi.setSystemTime(turnStartedAt + 180 * MINUTE)
    h.feed.onItems?.(null)
    h.write(
      'turn-1',
      { kind: 'turn', turnId: 'turn-1', state: 'running', startedAt: turnStartedAt },
      turnStartedAt
    )
    h.feed.onSeed?.('ready')

    await vi.advanceTimersByTimeAsync(9 * MINUTE)
    expect(h.leadMail()).toEqual([])

    await vi.advanceTimersByTimeAsync(1 * MINUTE)
    expect(h.leadMail().map((m) => m.subject)).toEqual(['Worker has made no progress'])
  })

  it('tracks Antigravity in-turn background tasks across restart and repeats every 55 min', async () => {
    const h = harness({ agent: 'antigravity' })
    const startedAt = Date.now()
    vi.setSystemTime(startedAt + 40 * MINUTE)
    h.feed.onItems?.(null)
    h.write(
      'bg1',
      {
        kind: 'message',
        role: 'assistant',
        blocks: [
          {
            type: 'background-task',
            taskId: 'task-1',
            kind: 'command',
            label: 'node capture.mjs',
            state: 'working',
            startedAt
          }
        ]
      },
      startedAt
    )
    h.feed.onSeed?.('ready')

    // 10-min model check must NOT fire while the in-turn background command runs.
    await vi.advanceTimersByTimeAsync(14 * MINUTE)
    expect(h.workerMail()).toEqual([])
    expect(h.leadMail()).toEqual([])

    // Fires at remaining 15 min (55 min total since startedAt), then repeats 55 min later.
    await vi.advanceTimersByTimeAsync(1 * MINUTE)
    expect(h.workerMail()).toEqual([
      expect.objectContaining({
        from: BACKGROUND_WAKE_SENDER,
        subject: 'Command wait reached 55 min'
      })
    ])
    expect(h.leadMail()).toEqual([])

    await vi.advanceTimersByTimeAsync(55 * MINUTE)
    expect(h.workerMail()).toHaveLength(2)
    expect(h.leadMail()).toEqual([])
  })

  it('does not wake if the command ends before the deadline or settles while the wakeability probe is in flight', async () => {
    const before = harness({ agent: 'antigravity' })
    before.write('bg1', {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'background-task',
          taskId: 'k1',
          kind: 'command',
          label: './job.sh',
          state: 'working',
          startedAt: Date.now()
        }
      ]
    })
    await vi.advanceTimersByTimeAsync(30 * MINUTE)
    before.write('bg1', {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'background-task',
          taskId: 'k1',
          kind: 'command',
          label: './job.sh',
          state: 'done',
          startedAt: Date.now()
        }
      ]
    })
    before.watch.observe(SESSION, 'idle')
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(before.workerMail()).toEqual([])

    const gate = Promise.withResolvers<null>()
    const race = harness({ agent: 'antigravity', checkWorkerWakeability: () => gate.promise })
    race.write('bg2', {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'background-task',
          taskId: 'k2',
          kind: 'command',
          label: './job.sh',
          state: 'working',
          startedAt: Date.now()
        }
      ]
    })
    await vi.advanceTimersByTimeAsync(55 * MINUTE)
    race.watch.observe(SESSION, 'idle')
    gate.resolve(null)
    await vi.advanceTimersByTimeAsync(1)
    expect(race.workerMail()).toEqual([])
    expect(race.leadMail()).toEqual([])
  })

  it('does not send an instant second wake or duplicate can-not-wake note when parallel commands start or end', async () => {
    // Repro S1: command wakes at 55 min, second command starts at 60 min -> no instant second wake.
    const s1 = harness({ agent: 'claude' })
    s1.write('t1', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: './soak.sh' },
      state: 'running'
    })
    await vi.advanceTimersByTimeAsync(55 * MINUTE)
    expect(s1.workerMail()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    s1.write('t2', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: './build.sh' },
      state: 'running'
    })
    await vi.advanceTimersByTimeAsync(49 * MINUTE)
    expect(s1.workerMail()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1 * MINUTE)
    expect(s1.workerMail()).toHaveLength(2)

    // Repro S2: two commands wake at 55 min, one finishes at 60 min -> no instant second wake.
    const s2 = harness({ agent: 'claude' })
    s2.write('t1', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: './soak.sh' },
      state: 'running'
    })
    s2.write('t2', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: './build.sh' },
      state: 'running'
    })
    await vi.advanceTimersByTimeAsync(55 * MINUTE)
    expect(s2.workerMail()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    s2.write('t2', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: './build.sh' },
      state: 'completed'
    })
    await vi.advanceTimersByTimeAsync(49 * MINUTE)
    expect(s2.workerMail()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1 * MINUTE)
    expect(s2.workerMail()).toHaveLength(2)

    // Can't-wake lead note stays once per stretch when a parallel command starts afterward.
    const unwakeable = harness({
      agent: 'claude',
      checkWorkerWakeability: async () => 'closed-chat'
    })
    unwakeable.write('t1', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: './soak.sh' },
      state: 'running'
    })
    await vi.advanceTimersByTimeAsync(55 * MINUTE)
    expect(
      unwakeable.leadMail().filter((m) => m.subject.includes('could not be woken'))
    ).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    unwakeable.write('t2', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: './build.sh' },
      state: 'running'
    })
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(
      unwakeable.leadMail().filter((m) => m.subject.includes('could not be woken'))
    ).toHaveLength(1)
  })

  it('does not send a 55-min wake while the worker is blocked waiting on coordinator mail or ask', async () => {
    let waitingQuestion = true
    const asking = harness({
      agent: 'claude',
      isWaitingForQuestion: () => waitingQuestion
    })
    asking.write('t1', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'orca orchestration ask --question "proceed?"' },
      state: 'running'
    })
    await vi.advanceTimersByTimeAsync(120 * MINUTE)
    expect(asking.workerMail()).toEqual([])
    expect(asking.leadMail()).toEqual([])

    // Once the coordinator answers and the worker is no longer waiting, the wake resumes if still running.
    waitingQuestion = false
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(asking.workerMail()).toHaveLength(1)

    const waitingMail = harness({
      agent: 'claude',
      isWaitingForMail: () => true
    })
    waitingMail.write('t2', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'orca orchestration check --wait' },
      state: 'running'
    })
    await vi.advanceTimersByTimeAsync(120 * MINUTE)
    expect(waitingMail.workerMail()).toEqual([])
  })

  it('still counts in-turn background-task rows as activity for the 10-min no-progress check', async () => {
    const h = harness({ agent: 'claude' })
    await vi.advanceTimersByTimeAsync(8 * MINUTE)
    h.write('bg1', {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'background-task',
          taskId: 'bg-status-1',
          kind: 'command',
          label: 'node server.mjs',
          state: 'working',
          isDaemon: true
        }
      ]
    })

    // Background-task row at 8 min reset the 10-min clock, so no note fires at 10 min or 17 min.
    await vi.advanceTimersByTimeAsync(9 * MINUTE)
    expect(h.leadMail()).toEqual([])

    // Fires 10 min after the background-task row (18 min total).
    await vi.advanceTimersByTimeAsync(1 * MINUTE)
    expect(h.leadMail().map((m) => m.subject)).toEqual(['Worker has made no progress'])
  })
})
