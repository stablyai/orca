import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalProducerLinkage,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { ChatWorkerModelWait, type ChatModelWaitJournal } from './chat-worker-model-wait'
import { readWorkerModelWaitStall } from './worker-model-wait-stalls'

const SESSION = testOrcaSessionId('9c4a7b20-5e1d-4f83-8b14-2a6e3d5c8f21')
const MINUTE = 60_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

function passiveChatWorker(options?: { chatWaitsOnBackground?: () => boolean }) {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const dispatchId = createRootDispatch(
    db,
    db.createTask({ spec: 'work', runId: run.id }).id,
    formatOrcaSessionAddress(SESSION)
  ).id
  const feed: { onItems?: Parameters<ChatModelWaitJournal['observe']>[1] } = {}
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      feed.onItems = listener
      return () => {
        delete feed.onItems
      }
    }
  }
  let sequence = 0
  let activeTimers = 0
  const setTimer = (runCallback: () => void, delayMs: number) => {
    activeTimers++
    let settled = false
    const handle = setTimeout(() => {
      if (!settled) {
        settled = true
        activeTimers--
        runCallback()
      }
    }, delayMs)
    return () => {
      if (!settled) {
        settled = true
        activeTimers--
        clearTimeout(handle)
      }
    }
  }
  const watch = new ChatWorkerModelWait(
    {
      getDb: () => db,
      notify: () => {},
      isWaitingForMail: () => false,
      ...(options?.chatWaitsOnBackground
        ? { chatWaitsOnBackground: options.chatWaitsOnBackground }
        : {})
    },
    journal,
    setTimer
  )
  onTestFinished(() => {
    watch.dispose()
    db.close()
  })
  watch.observe(SESSION, 'working')
  const write = (
    itemId: string,
    body: AgentJournalItemBody,
    linkage?: AgentJournalProducerLinkage & Pick<AgentJournalRenderItem, 'turnScope'>
  ) =>
    feed.onItems?.([
      {
        itemId,
        body,
        revision: ++sequence,
        sequence,
        observedAt: Date.now(),
        ...linkage
      }
    ])
  return {
    dispatchId,
    write,
    activeTimers: () => activeTimers,
    mail: () => db.getUnreadRunMailbox(run.id, 100, ['escalation'])
  }
}

const bashTool = (state: 'running' | 'completed'): AgentJournalToolCallItem => ({
  kind: 'tool-call',
  name: 'Bash',
  input: { command: 'make' },
  state
})

it('disarms model-wait alerts between root turns while the session stays working in monitoring mode', async () => {
  const worker = passiveChatWorker()
  worker.write('turn-1', { kind: 'turn', turnId: 'turn-1', state: 'running' })
  expect(worker.activeTimers()).toBe(1)
  await vi.advanceTimersByTimeAsync(5 * MINUTE)

  // Lead turn finishes while background tasks/timers keep the session working.
  worker.write('turn-1', { kind: 'turn', turnId: 'turn-1', state: 'completed' })
  expect(worker.activeTimers()).toBe(0)

  await vi.advanceTimersByTimeAsync(20 * MINUTE)
  worker.write(
    'subagent-progress',
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'still running' }] },
    { agentId: 'subagent-1' }
  )
  await vi.advanceTimersByTimeAsync(130 * MINUTE)
  expect(worker.mail()).toEqual([])
  expect(readWorkerModelWaitStall(worker.dispatchId)).toBeUndefined()
  expect(worker.activeTimers()).toBe(0)

  // A subsequent running root turn resumes normal 10-minute stall detection.
  worker.write('turn-2', { kind: 'turn', turnId: 'turn-2', state: 'running' })
  expect(worker.activeTimers()).toBe(1)
  await vi.advanceTimersByTimeAsync(10 * MINUTE - 1)
  expect(worker.mail()).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.mail().map(({ subject }) => subject)).toEqual(['Worker has made no progress'])
})

it('stays quiet without a running root turn when the chat waits on background work', async () => {
  const worker = passiveChatWorker({ chatWaitsOnBackground: () => true })
  expect(worker.activeTimers()).toBe(0)
  await vi.advanceTimersByTimeAsync(30 * MINUTE)
  expect(worker.mail()).toEqual([])
})

it.each(['schedule', 'swarm_wait'])(
  'exempts passive wait tool %s from tool-quiet and model-wait alerts until it completes',
  async (toolName) => {
    const worker = passiveChatWorker()
    const scope = { turnScope: { kind: 'turn', turnItemId: 'turn-wait' } } as const
    worker.write('turn-wait', { kind: 'turn', turnId: 'turn-wait', state: 'running' })
    worker.write(
      'wait-tool',
      { kind: 'tool-call', name: toolName, input: { DurationSeconds: 900 }, state: 'running' },
      scope
    )
    expect(worker.activeTimers()).toBe(0)

    await vi.advanceTimersByTimeAsync(130 * MINUTE)
    expect(worker.mail()).toEqual([])
    expect(readWorkerModelWaitStall(worker.dispatchId)).toBeUndefined()

    // Once the wait tool returns, normal 10-minute model-wait tracking resumes from completion.
    worker.write(
      'wait-tool',
      { kind: 'tool-call', name: toolName, input: { DurationSeconds: 900 }, state: 'completed' },
      scope
    )
    expect(worker.activeTimers()).toBe(1)
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 1)
    expect(worker.mail()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(worker.mail().map(({ subject }) => subject)).toEqual(['Worker has made no progress'])
  }
)

it('still monitors a parallel active tool while schedule is running and pauses once only schedule remains', async () => {
  const worker = passiveChatWorker()
  const scope = { turnScope: { kind: 'turn', turnItemId: 'turn-mixed' } } as const
  worker.write('turn-mixed', { kind: 'turn', turnId: 'turn-mixed', state: 'running' })
  worker.write(
    'sched',
    { kind: 'tool-call', name: 'schedule', input: { DurationSeconds: 1200 }, state: 'running' },
    scope
  )
  worker.write('bash', bashTool('running'), scope)
  expect(worker.activeTimers()).toBe(1)

  await vi.advanceTimersByTimeAsync(15 * MINUTE - 1)
  expect(worker.mail()).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.mail().map(({ body }) => body)).toEqual([
    expect.stringContaining('no tool output from Bash')
  ])

  // Once the active tool completes and only schedule remains, no further stall fires.
  worker.write('bash', bashTool('completed'), scope)
  expect(worker.activeTimers()).toBe(0)
  await vi.advanceTimersByTimeAsync(30 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
})

it('monitors a live non-passive thread-scoped tool that starts after a root turn ends and returns to passive rest when it finishes', async () => {
  const worker = passiveChatWorker()
  worker.write('turn-1', { kind: 'turn', turnId: 'turn-1', state: 'running' })
  worker.write('turn-1', { kind: 'turn', turnId: 'turn-1', state: 'completed' })
  expect(worker.activeTimers()).toBe(0)

  // Stale tool updates scoped to the ended turn remain ignored.
  worker.write('stale-bash', bashTool('running'), {
    turnScope: { kind: 'turn', turnItemId: 'turn-1' }
  })
  expect(worker.activeTimers()).toBe(0)

  // A passive wait tool arriving after turn end keeps the watch paused.
  worker.write('grace-schedule', {
    kind: 'tool-call',
    name: 'schedule',
    input: { DurationSeconds: 1200 },
    state: 'running'
  })
  expect(worker.activeTimers()).toBe(0)

  // A live non-passive thread-scoped tool (e.g. starting inside the stop grace window) arms the 15-minute quiet-tool timer.
  worker.write('grace-bash', bashTool('running'))
  expect(worker.activeTimers()).toBe(1)

  await vi.advanceTimersByTimeAsync(15 * MINUTE - 1)
  expect(worker.mail()).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(worker.mail().map(({ subject, body }) => ({ subject, body }))).toEqual([
    {
      subject: 'Worker tool has gone quiet',
      body: expect.stringContaining('no tool output from Bash')
    }
  ])

  // Once the trailing tool finishes without a new root turn starting, the watch returns to passive rest.
  worker.write('grace-bash', bashTool('completed'))
  expect(worker.activeTimers()).toBe(0)
  await vi.advanceTimersByTimeAsync(30 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
})
