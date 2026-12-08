import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { publishSystemResume, publishSystemSuspend } from '../../../../power/system-power-lifecycle'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { ChatWorkerModelWait, type ChatModelWaitJournal } from './chat-worker-model-wait'
import type { WorkerWakeabilityCheck } from './worker-wake-delivery'

const SESSION = testOrcaSessionId('9c4e7f10-2b3a-4c8d-9e11-5a6b7c8d9e01')
const T0 = 1_700_000_000_000
const MINUTE = 60_000

describe('open-turn chat worker command deadlines', () => {
  let db: OrchestrationDb
  let runId: string
  let dispatchId: string
  let now: number

  beforeEach(() => {
    now = T0
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(T0)
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'ship',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_c:11111111-1111-4111-8111-111111111111'
    })
    runId = run.id
    const task = db.createTask({ spec: 'chat work', runId })
    dispatchId = createRootDispatch(db, task.id, formatOrcaSessionAddress(SESSION)).id
  })

  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  const advance = async (ms: number) => {
    now += ms
    await vi.advanceTimersByTimeAsync(ms)
  }

  const workerWakes = () =>
    db.db
      .prepare(
        'SELECT subject, body FROM messages WHERE to_handle = ? AND from_handle = ? ORDER BY rowid'
      )
      .all(`dispatch:${dispatchId}`, BACKGROUND_WAKE_SENDER)
      .map((r) => ({ subject: String(r.subject), body: String(r.body) }))

  const leadMail = () => db.getUnreadRunMailbox(runId, 100, ['escalation'])

  function startWatch(opts?: {
    agent?: string
    checkWorkerWakeability?: WorkerWakeabilityCheck
    seedItems?: AgentJournalRenderItem[]
  }) {
    const feed: {
      onItems?: Parameters<ChatModelWaitJournal['observe']>[1]
      onSeed?: Parameters<ChatModelWaitJournal['observe']>[2]
    } = {}
    let seq = 0
    const journal: ChatModelWaitJournal = {
      observe: (_sessionId, listener, onSeed) => {
        feed.onItems = listener
        feed.onSeed = onSeed
        if (opts?.seedItems) {
          listener(null)
          listener(opts.seedItems)
          onSeed('ready')
        }
        return () => {
          delete feed.onItems
          delete feed.onSeed
        }
      }
    }
    const watch = new ChatWorkerModelWait(
      {
        getDb: () => db,
        notify: () => {},
        isWaitingForMail: () => false,
        readSessionAgent: () => opts?.agent,
        checkWorkerWakeability: opts?.checkWorkerWakeability
      },
      journal
    )
    watch.observe(SESSION, 'working')
    const write = (itemId: string, body: AgentJournalItemBody, observedAt = now) =>
      feed.onItems?.([{ itemId, body, revision: ++seq, sequence: seq, observedAt }])
    return { watch, write }
  }

  it('does not wake when a command ends before its deadline', async () => {
    const { watch, write } = startWatch({ agent: 'claude' })
    write('cmd-1', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'pnpm test' },
      state: 'running'
    })
    await advance(54 * MINUTE)
    write('cmd-1', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'pnpm test' },
      state: 'completed'
    })
    await advance(5 * MINUTE)
    expect(workerWakes()).toEqual([])
    expect(leadMail()).toEqual([])
    watch.dispose()
  })

  it('does not double-wake when command ends or worker finishes at the exact deadline moment', async () => {
    let resolveProbe!: (reason: null) => void
    const { watch, write } = startWatch({
      agent: 'claude',
      checkWorkerWakeability: () => new Promise<null>((resolve) => (resolveProbe = resolve))
    })
    write('cmd-1', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'make' },
      state: 'running'
    })
    await advance(55 * MINUTE)
    // Command ends while wakeability probe is still in flight -> no deadline wake.
    write('cmd-1', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'make' },
      state: 'completed'
    })
    resolveProbe(null)
    await Promise.resolve()
    expect(workerWakes()).toEqual([])

    // Start a second command; worker finishes (dispatch completed) at the exact deadline moment.
    let resolveFinish!: (reason: null) => void
    watch.dispose()
    const second = startWatch({
      agent: 'claude',
      checkWorkerWakeability: () => new Promise<null>((resolve) => (resolveFinish = resolve))
    })
    second.write('cmd-2', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'make' },
      state: 'running'
    })
    await advance(55 * MINUTE)
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatchId)
    resolveFinish(null)
    await Promise.resolve()
    expect(workerWakes()).toEqual([])
    expect(leadMail()).toEqual([])
    second.watch.dispose()
  })

  it('uses explicit command timeouts (Claude Bash timeout, agy NotificationTimeoutSeconds, --timeout)', async () => {
    const claude = startWatch({ agent: 'claude' })
    claude.write('bash-1', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'pnpm test', timeout: 120_000 },
      state: 'running'
    })
    await advance(119_999)
    expect(workerWakes()).toEqual([])
    await advance(1)
    expect(workerWakes()).toHaveLength(1)
    expect(workerWakes()[0]!.body).toContain('reached 2 min.')
    claude.watch.dispose()

    const agy = startWatch({ agent: 'antigravity' })
    agy.write('bg-msg', {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'background-task',
          taskId: 'task-1',
          kind: 'command',
          label: './soak.sh',
          state: 'working',
          startedAt: now,
          timeoutMs: 3 * MINUTE
        }
      ]
    })
    await advance(3 * MINUTE - 1)
    expect(workerWakes()).toHaveLength(1)
    await advance(1)
    expect(workerWakes()).toHaveLength(2)
    expect(workerWakes()[1]!.body).toContain('`./soak.sh` reached 3 min.')
    agy.watch.dispose()
  })

  it('never triggers command deadlines for intentional daemons (isDaemon: true)', async () => {
    const agy = startWatch({ agent: 'antigravity' })
    agy.write('dev-msg', {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'background-task',
          taskId: 'dev-1',
          kind: 'command',
          label: 'pnpm dev',
          state: 'working',
          startedAt: now,
          isDaemon: true
        }
      ]
    })
    await advance(120 * MINUTE)
    expect(workerWakes()).toEqual([])
    agy.watch.dispose()
  })

  it('keeps elapsed time across Orca restart mid-wait via journal seed and avoids duplicate 1st wake', async () => {
    const startedAt = T0
    await advance(40 * MINUTE)
    const seedItems: AgentJournalRenderItem[] = [
      {
        itemId: 'bg-msg',
        revision: 1,
        sequence: 1,
        observedAt: startedAt,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [
            {
              type: 'background-task',
              taskId: 'soak-1',
              kind: 'command',
              label: './soak.sh',
              state: 'working',
              startedAt
            }
          ]
        }
      }
    ]
    const afterFirstRestart = startWatch({ agent: 'antigravity', seedItems })
    await advance(15 * MINUTE - 1)
    expect(workerWakes()).toEqual([])
    await advance(1)
    expect(workerWakes()).toHaveLength(1)
    expect(leadMail()).toEqual([])
    afterFirstRestart.watch.dispose()

    // Restart again 20 min after 1st wake: fires 2nd wake + ONE lead note 35 min later.
    await advance(20 * MINUTE)
    const afterSecondRestart = startWatch({ agent: 'antigravity', seedItems })
    await advance(35 * MINUTE - 1)
    expect(workerWakes()).toHaveLength(1)
    expect(leadMail()).toEqual([])
    await advance(1)
    expect(workerWakes()).toHaveLength(2)
    expect(leadMail()).toHaveLength(1)
    expect(leadMail()[0]!.subject).toBe('Worker command wait reached its deadline a second time')
    afterSecondRestart.watch.dispose()
  })

  it('excludes Mac sleep time and re-arms on resume', async () => {
    const { watch, write } = startWatch({ agent: 'claude' })
    write('cmd-1', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'make' },
      state: 'running'
    })
    await advance(30 * MINUTE)
    publishSystemSuspend()
    await advance(60 * MINUTE)
    expect(workerWakes()).toEqual([])
    publishSystemResume()
    await advance(25 * MINUTE - 1)
    expect(workerWakes()).toEqual([])
    await advance(1)
    expect(workerWakes()).toHaveLength(1)
    watch.dispose()
  })

  it('keeps 10-min model-wait deduped from command deadlines and applies the open-turn predicate', async () => {
    // Antigravity in-turn background command uses command deadline, NOT 10-min model-wait.
    const agy = startWatch({ agent: 'antigravity' })
    agy.write('bg-msg', {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'background-task',
          taskId: 'run-1',
          kind: 'command',
          label: './build.sh',
          state: 'working',
          startedAt: now
        }
      ]
    })
    await advance(15 * MINUTE)
    expect(leadMail()).toEqual([])
    expect(workerWakes()).toEqual([])
    agy.watch.dispose()

    // Claude open turn with only an unrelated background dev server still uses 10-min model-wait.
    const claude = startWatch({ agent: 'claude' })
    claude.write('bg-dev', {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'background-task',
          taskId: 'dev-server',
          kind: 'command',
          label: 'pnpm dev',
          state: 'working',
          startedAt: now
        }
      ]
    })
    await advance(10 * MINUTE)
    expect(leadMail().map((m) => m.subject)).toEqual(['Worker has made no progress'])
    expect(workerWakes()).toEqual([])
    claude.watch.dispose()
  })
})
