import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import type { ChatModelWaitJournal } from './chat-model-wait-journal'
import { ChatWorkerModelWait } from './chat-worker-model-wait'

const SESSION = testOrcaSessionId('3e9a6c21-4b7d-4f58-8a02-6d1c9e4b7f13')
const MINUTE = 60_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

/** One chat worker on an open Dispatch, with a journal the test writes rows into. */
function chatWorker() {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const rows = new Map<string, AgentJournalRenderItem>()
  // As the journal's head does: every write, a revision included, moves it.
  let head = 0
  // Item reads the test holds open, as a slow journal reader would.
  const held = new Map<string, Promise<void>>()
  const holdRead = (itemId: string) => {
    let release = () => {}
    held.set(itemId, new Promise<void>((resolve) => (release = resolve)))
    return () => {
      held.delete(itemId)
      release()
    }
  }
  const feed: {
    onItems?: (ids: readonly string[] | null, cursor?: { epoch: string; sequence: number }) => void
  } = {}
  const cursor = () => ({ epoch: 'epoch-1', sequence: head })
  const journal: ChatModelWaitJournal = {
    observe: (_sessionId, listener) => {
      feed.onItems = listener
      // As the host does: a subscription opens with a reset of what it already holds.
      listener(null, cursor())
      return () => {}
    },
    item: async (_sessionId, itemId) => {
      await held.get(itemId)
      return rows.get(itemId) ?? null
    },
    latestTurn: async () => {
      const turn = rows.get('turn-1')
      return turn?.body.kind === 'turn'
        ? { itemId: turn.itemId, observedAt: turn.observedAt, turn: turn.body }
        : null
    }
  }
  let sequence = 0
  const write = async (itemId: string, body: AgentJournalItemBody) => {
    // As the journal does: a revision keeps the row's place and first-seen time.
    const earlier = rows.get(itemId)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only these fields.
    rows.set(itemId, {
      itemId,
      body,
      revision: (earlier?.revision ?? 0) + 1,
      sequence: earlier?.sequence ?? ++sequence,
      observedAt: earlier?.observedAt ?? Date.now(),
      turnScope: { kind: 'turn', turnItemId: 'turn-1' }
    } as AgentJournalRenderItem)
    head += 1
    feed.onItems?.([itemId], cursor())
    await vi.advanceTimersByTimeAsync(0)
  }
  const watch = (processStartedAt?: number) =>
    new ChatWorkerModelWait(
      { getDb: () => db, notify: () => {}, isWaitingForMail: () => false },
      journal,
      undefined,
      undefined,
      processStartedAt
    )
  const mail = () => db.getUnreadRunMailbox(run.id, 100, ['escalation', 'status'])
  return { db, run, write, watch, mail, holdRead }
}

function openDispatch(db: OrchestrationDb, runId: string): string {
  const taskId = db.createTask({ spec: 'work', runId }).id
  return createRootDispatch(db, taskId, formatOrcaSessionAddress(SESSION)).id
}

const toolCall = (state: 'running' | 'completed'): AgentJournalItemBody => ({
  kind: 'tool-call',
  name: 'Bash',
  input: { command: 'make' },
  state
})

const turnRow: AgentJournalItemBody = { kind: 'turn', turnId: 'turn-1', state: 'running' }

it('tells the coordinator once, as a typed stall, when nothing follows a finished tool call', async () => {
  const worker = chatWorker()
  const dispatchId = openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('tool-1', toolCall('running'))
  await vi.advanceTimersByTimeAsync(3 * MINUTE)
  await worker.write('tool-1', toolCall('completed'))
  // The turn row records the provider's context use just after the tool: not model output.
  await worker.write('turn-1', turnRow)
  await worker.write('turn-1', turnRow)
  await vi.advanceTimersByTimeAsync(40 * MINUTE)

  const [stall, ...rest] = worker.mail()
  expect(rest).toEqual([])
  expect(stall).toMatchObject({ type: 'escalation', priority: 'high' })
  expect(JSON.parse(stall.payload ?? '{}')).toMatchObject({ dispatchId, modelWait: 'stalled' })
  expect(stall.body).toContain('has produced nothing for 10 min after its last tool call')
  expect(stall.body).toContain('likely a stuck provider stream')
  expect(stall.body).toContain(`worker-stop --dispatch ${dispatchId}`)
  expect(stall.body).toContain(`--retry-of ${dispatchId} --agent <other>`)
  watch.dispose()
  worker.db.close()
})

it('sends nothing when output resumes before the wait runs out, or a long tool is still running', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('tool-1', toolCall('completed'))
  await vi.advanceTimersByTimeAsync(9 * MINUTE)
  await worker.write('reply', { kind: 'message', role: 'assistant', blocks: [] })
  await worker.write('tool-2', toolCall('running'))
  // A legitimately long tool: an hour of tool time is not model time.
  await vi.advanceTimersByTimeAsync(60 * MINUTE)
  expect(worker.mail()).toEqual([])
  watch.dispose()
  worker.db.close()
})

it('sends nothing for a worker whose turn ended into a background wait', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('tool-1', toolCall('completed'))
  // The turn ends with its background task still running: the chat rests until it exits.
  watch.observe(SESSION, 'idle')
  await vi.advanceTimersByTimeAsync(60 * MINUTE)
  expect(worker.mail()).toEqual([])
  watch.dispose()
  worker.db.close()
})

it('does not tell the same stall again after an app restart', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const before = worker.watch()
  before.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('tool-1', toolCall('completed'))
  // A context-usage revision of the turn row, after the tool.
  await worker.write('turn-1', turnRow)
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  before.dispose()

  // The restarted app's watch sees no new output: the journal still ends at the same tool call.
  const after = worker.watch()
  after.observe(SESSION, 'working')
  await vi.advanceTimersByTimeAsync(30 * MINUTE)
  expect(worker.mail()).toHaveLength(1)

  // Output resuming and stalling again after a new tool call is a new stall.
  await worker.write('tool-2', toolCall('completed'))
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  expect(worker.mail()).toHaveLength(2)
  after.dispose()
  worker.db.close()
})

it('tells a wait that spans a restart within ten minutes of the restart, once', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const before = worker.watch()
  before.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('tool-1', toolCall('completed'))
  await vi.advanceTimersByTimeAsync(9 * MINUTE)
  before.dispose()

  const after = worker.watch()
  after.observe(SESSION, 'working')
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  // The restarted watch never saw the tool finish, so it tells the wait without the stall's label.
  const [wait, ...rest] = worker.mail()
  expect(rest).toEqual([])
  expect(JSON.parse(wait.payload ?? '{}')).toMatchObject({ modelWait: 'waiting' })
  await vi.advanceTimersByTimeAsync(30 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  after.dispose()
  worker.db.close()
})

it('keys a stall on the same tool live and after a restart when a parallel call streams output', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const before = worker.watch()
  before.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('tool-a', toolCall('running'))
  await worker.write('tool-b', toolCall('running'))
  await worker.write('tool-b', toolCall('completed'))
  // Tool A streams more output, then finishes: the newest-created finished call (B) keys it.
  await worker.write('tool-a', {
    kind: 'tool-call',
    name: 'Bash',
    input: { command: 'make all' },
    state: 'running'
  })
  await worker.write('tool-a', toolCall('completed'))
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  before.dispose()

  const after = worker.watch()
  after.observe(SESSION, 'working')
  await vi.advanceTimersByTimeAsync(30 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  after.dispose()
  worker.db.close()
})

it('labels no stall after a restart while a parallel call begun before it may still run', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const before = worker.watch()
  before.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('tool-a', toolCall('running'))
  await worker.write('tool-b', toolCall('running'))
  before.dispose()
  await vi.advanceTimersByTimeAsync(MINUTE)

  // After the restart B finishes while A runs on, unseen by the new watch.
  const after = worker.watch()
  after.observe(SESSION, 'working')
  await worker.write('tool-b', toolCall('completed'))
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  const stalls = worker.mail().filter((m) => m.subject === 'Worker looks stuck after a tool call')
  expect(stalls).toEqual([])
  after.dispose()
  worker.db.close()
})

it('gives a worker a fresh ten minutes after the machine slept, instead of telling at once', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('tool-1', toolCall('completed'))
  // The laptop sleeps an hour: the clock jumps, and the timer fires late on wake.
  vi.setSystemTime(Date.now() + 60 * MINUTE)
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(worker.mail()).toEqual([])
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  watch.dispose()
  worker.db.close()
})

it('labels no stall after a quick restart in a turn begun before this process', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const before = worker.watch()
  before.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('tool-a', toolCall('running'))
  await worker.write('tool-b', toolCall('running'))
  before.dispose()
  await vi.advanceTimersByTimeAsync(3_000)

  // Orca is back three seconds later: a new process, so the turn's start was never seen here.
  const after = worker.watch(Date.now())
  after.observe(SESSION, 'working')
  await worker.write('tool-b', toolCall('completed'))
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  const stalls = worker.mail().filter((m) => m.subject === 'Worker looks stuck after a tool call')
  expect(stalls).toEqual([])
  after.dispose()
  worker.db.close()
})

it('does not tell a told quiet again after the machine sleeps through a later check', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('reply', { kind: 'message', role: 'assistant', blocks: [] })
  await vi.advanceTimersByTimeAsync(11 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  vi.setSystemTime(Date.now() + 60 * MINUTE)
  await vi.advanceTimersByTimeAsync(30 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  watch.dispose()
  worker.db.close()
})

it('tells a second quiet after a slow read showed output, at the same journal head', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('tool-1', toolCall('completed'))
  await vi.advanceTimersByTimeAsync(9 * MINUTE)
  // The reply commits, but its read is slow: the wake goes at ten minutes anyway.
  const release = worker.holdRead('reply')
  await worker.write('reply', { kind: 'message', role: 'assistant', blocks: [] })
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  // The read lands: output resumed, and then the stream goes quiet with nothing more written.
  release()
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  expect(worker.mail()).toHaveLength(2)
  watch.dispose()
  worker.db.close()
})

it("labels no stall when a tool's read lands after the read of the output that followed it", async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  const release = worker.holdRead('tool-1')
  await worker.write('tool-1', toolCall('completed'))
  await worker.write('reply', { kind: 'message', role: 'assistant', blocks: [] })
  release()
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  const [wait, ...rest] = worker.mail()
  expect(rest).toEqual([])
  expect(wait.subject).toBe('Worker has made no progress')
  watch.dispose()
  worker.db.close()
})

it("keeps the stall label when an earlier reply's read lands after the tool that followed it", async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  const release = worker.holdRead('reply')
  await worker.write('reply', { kind: 'message', role: 'assistant', blocks: [] })
  await worker.write('tool-1', toolCall('completed'))
  release()
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  const [stall, ...rest] = worker.mail()
  expect(rest).toEqual([])
  expect(stall.subject).toBe('Worker looks stuck after a tool call')
  watch.dispose()
  worker.db.close()
})

it('counts a plan the model writes after a tool as output, but not a context-usage update', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('tool-1', toolCall('completed'))
  await worker.write('plan', { kind: 'status', text: '1. ship', presentation: 'plan-document' })
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  const [wait, ...rest] = worker.mail()
  expect(rest).toEqual([])
  expect(wait.subject).toBe('Worker has made no progress')
  watch.dispose()
  worker.db.close()
})

it('tells a stall after a file edit whose end the journal shows as a diff', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('edit', toolCall('running'))
  // As a file edit's end is journaled: its row becomes the diff it wrote.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only the kind.
  await worker.write('edit', { kind: 'diff', path: 'src/a.ts' } as AgentJournalItemBody)
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  const [stall, ...rest] = worker.mail()
  expect(rest).toEqual([])
  expect(stall.subject).toBe('Worker looks stuck after a tool call')
  watch.dispose()
  worker.db.close()
})

it('keeps the stall label when output queued behind a slow read came before the tool ended', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  const release = worker.holdRead('other')
  await worker.write('other', { kind: 'message', role: 'assistant', blocks: [] })
  await worker.write('task', toolCall('running'))
  await worker.write('child', { kind: 'message', role: 'assistant', blocks: [] })
  await worker.write('task', toolCall('completed'))
  release()
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  const [stall, ...rest] = worker.mail()
  expect(rest).toEqual([])
  expect(stall.subject).toBe('Worker looks stuck after a tool call')
  watch.dispose()
  worker.db.close()
})

it('tells a stall once though a context-usage update moves the stopwatch after it was told', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('tool-1', toolCall('completed'))
  await vi.advanceTimersByTimeAsync(11 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  await worker.write('turn-1', turnRow)
  await vi.advanceTimersByTimeAsync(30 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  watch.dispose()
  worker.db.close()
})

it('still wakes the coordinator when a running tool\'s ending read never answers', async () => {
  const worker = chatWorker()
  openDispatch(worker.db, worker.run.id)
  const watch = worker.watch()
  watch.observe(SESSION, 'working')
  await worker.write('turn-1', turnRow)
  await worker.write('tool-1', toolCall('running'))
  worker.holdRead('tool-1')
  await worker.write('tool-1', toolCall('completed'))
  await vi.advanceTimersByTimeAsync(12 * MINUTE)
  expect(worker.mail()).toHaveLength(1)
  watch.dispose()
  worker.db.close()
})
