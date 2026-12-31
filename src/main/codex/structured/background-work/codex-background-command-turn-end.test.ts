import { describe, expect, it } from 'vitest'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { CodexPromptRegistry } from '../prompts/codex-prompt-registry'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { restateKeptCodexBackgroundWork } from '../threads/codex-kept-turn-ordinals'
import { CodexBackgroundTaskTracker } from './codex-background-task-tracker'
import { settleCodexUnprovenCommands } from './codex-background-terminals'

const PRIMARY = 'thread-primary'

function started(id: string, item: Record<string, unknown> = {}, turnId = 'turn-1') {
  return {
    method: 'item/started',
    threadId: PRIMARY,
    params: {
      turnId,
      // Codex's approval proposal: the start an approved command keeps, with no process ID.
      item: { type: 'commandExecution', id, status: 'inProgress', source: 'agent', ...item }
    }
  }
}

function turnCompleted(turnId = 'turn-1', status = 'completed') {
  return {
    method: 'turn/completed',
    threadId: PRIMARY,
    params: { turn: { id: turnId, status } }
  }
}

function taskIds(tracker: CodexBackgroundTaskTracker): string[] {
  return tracker.state?.tasks?.map((task) => task.id) ?? []
}

describe('Codex commands that outlive their turn', () => {
  it('ends commands once Codex no longer lists them, keeping listed ones by itemId or processId', () => {
    const tracker = new CodexBackgroundTaskTracker(PRIMARY)
    tracker.observe(started('dropped'))
    tracker.observe(started('approved-server'))
    tracker.observe(
      started('unified', { source: 'unifiedExecStartup', processId: 'proc-1', command: 'sleep 9' })
    )
    tracker.observe(turnCompleted())
    const unproven = tracker.takeUnprovenCommands()
    expect([...unproven]).toEqual([[PRIMARY, ['dropped', 'approved-server', 'unified']]])
    expect(tracker.takeUnprovenCommands().size).toBe(0)
    tracker.drainChildWorkEvidence(1)

    tracker.endUnlisted(PRIMARY, unproven.get(PRIMARY) ?? [], {
      itemIds: new Set(['approved-server']),
      processIds: new Set(['proc-1'])
    })

    expect(taskIds(tracker)).toEqual([
      'codex-command:primary:approved-server',
      'codex-command:primary:unified'
    ])
    expect(tracker.relayOpenWork(false).command).toEqual([
      [PRIMARY, 'approved-server'],
      [PRIMARY, 'unified']
    ])
    expect(tracker.drainChildWorkEvidence(2)).toEqual([
      {
        type: 'removed',
        observedAt: 2,
        handle: { idKind: 'task_id', id: 'codex-command:primary:dropped' }
      }
    ])
    // A late completion of the ended command changes nothing.
    expect(
      tracker.observe({ ...started('dropped', { status: 'failed' }), method: 'item/completed' })
    ).toBe(false)
    expect(tracker.drainChildWorkEvidence(3)).toEqual([])
  })

  it('leaves a command backgrounded after the list was asked for to the next answer', () => {
    const tracker = new CodexBackgroundTaskTracker(PRIMARY)
    tracker.observe(started('dropped'))
    tracker.observe(turnCompleted())
    const firstAsk = tracker.takeUnprovenCommands().get(PRIMARY) ?? []
    tracker.observe(started('approved-server', {}, 'turn-2'))
    tracker.observe(turnCompleted('turn-2'))

    tracker.endUnlisted(PRIMARY, firstAsk, { itemIds: new Set(), processIds: new Set() })

    expect(taskIds(tracker)).toEqual(['codex-command:primary:approved-server'])
    expect([...tracker.takeUnprovenCommands()]).toEqual([[PRIMARY, ['approved-server']]])
  })

  it('keeps a start that arrives after its turn ended, as its approval may still be pending', async () => {
    const tracker = new CodexBackgroundTaskTracker(PRIMARY)
    tracker.observe(turnCompleted())
    tracker.observe({
      method: 'turn/started',
      threadId: PRIMARY,
      params: { turn: { id: 'turn-2', status: 'inProgress' } }
    })
    tracker.observe(started('late-approval'))

    await settlerFor(tracker, [() => ({ data: [], nextCursor: null })])()

    expect(taskIds(tracker)).toEqual(['codex-command:primary:late-approval'])
    expect(tracker.relayOpenWork(true).command).toEqual([[PRIMARY, 'late-approval']])
  })

  it('asks about surviving processes again at each later primary turn end', async () => {
    const CHILD = 'thread-child'
    const requests: string[] = []
    const lists: Record<string, string[]> = { [CHILD]: ['child', 'approved'], [PRIMARY]: ['late'] }
    const tracker = new CodexBackgroundTaskTracker(PRIMARY)
    const settle = settlerFor(
      tracker,
      Array.from({ length: 6 }, () => (threadId: string) => {
        requests.push(threadId)
        return {
          data: (lists[threadId] ?? []).map((itemId) => ({ itemId, processId: `proc-${itemId}` })),
          nextCursor: null
        }
      })
    )
    const endTurn = async (turnId: string, threadId = PRIMARY) => {
      tracker.observe({ ...turnCompleted(turnId), threadId })
      await settle()
    }
    tracker.observe({
      ...started('child', { processId: 'proc-child' }, 'child-1'),
      threadId: CHILD
    })
    tracker.observe({ ...started('approved', {}, 'child-1'), threadId: CHILD })
    await endTurn('child-1', CHILD)
    await endTurn('turn-1')
    tracker.observe(started('late', { processId: 'proc-late' }))
    tracker.observe(started('late-approval'))
    await settle()
    expect(requests).toEqual([CHILD, CHILD])

    await endTurn('turn-2')
    const open = () => tracker.relayOpenWork(false).command.map(([, itemId]) => itemId)
    expect(open()).toEqual(['child', 'approved', 'late', 'late-approval'])

    lists[CHILD] = []
    lists[PRIMARY] = []
    await endTurn('turn-3')
    expect(open()).toEqual(['late-approval'])
    expect(requests).toHaveLength(6)

    await endTurn('turn-4')
    expect(open()).toEqual(['late-approval'])
    expect(requests).toHaveLength(6)
  })

  it('offers Stop on commands whose start named no process once Codex lists them', async () => {
    const delivered: AgentChildWorkEvidence[] = []
    const tracker = new CodexBackgroundTaskTracker(PRIMARY, undefined, {
      deliver: (evidence) => delivered.push(...evidence),
      now: () => 10
    })
    // A reattach restates a command from an earlier turn by its ID alone.
    restateKeptCodexBackgroundWork(
      tracker,
      [{ threadId: PRIMARY, turnId: 'turn-1', status: 'completed', items: [] }],
      [],
      [[PRIMARY, 'carried']]
    )
    tracker.observe(started('approved', { command: "/bin/zsh -lc 'sleep 902'" }, 'turn-2'))
    tracker.observe(turnCompleted('turn-2'))
    const list = () => ({
      data: [
        { itemId: 'carried', processId: '11', command: 'sleep 901' },
        { itemId: 'approved', processId: '12', command: 'sleep 902' }
      ],
      nextCursor: null
    })

    await settlerFor(tracker, [list])()

    const rows = delivered.flatMap((edge) => (edge.type === 'live' ? [edge.child] : []))
    expect(rows.slice(-2)).toMatchObject([
      {
        handle: { id: 'codex-command:primary:carried' },
        description: 'sleep 901',
        stoppable: true
      },
      {
        handle: { id: 'codex-command:primary:approved' },
        description: "/bin/zsh -lc 'sleep 902'",
        stoppable: true
      }
    ])
    expect(tracker.backgroundProcesses(['codex-command:primary:carried'])).toEqual([
      { threadId: PRIMARY, processId: '11' }
    ])
  })

  it('never points a command at the process of a later turn that reused its ID', async () => {
    const tracker = new CodexBackgroundTaskTracker(PRIMARY)
    tracker.observe(started('reused', { command: 'sleep 60' }))
    tracker.observe(turnCompleted('turn-1'))
    tracker.observe(started('reused', { command: 'sleep 900' }, 'turn-2'))
    tracker.observe(started('other', { command: 'sleep 901', processId: '13' }, 'turn-2'))
    tracker.beginTerminalStopProbe()
    tracker.observe(turnCompleted('turn-2'))
    const list = () => ({
      data: [
        { itemId: 'reused', processId: '12', command: 'sleep 900' },
        { itemId: 'other', processId: '13', command: 'sleep 901' }
      ],
      nextCursor: null
    })

    await settlerFor(tracker, [list])()
    // The probe times out, but the list already proved this Codex can stop terminals.
    tracker.settleTerminalStopProbe('unknown')

    expect(
      tracker.backgroundProcesses(['codex-command:primary:reused', 'codex-command:primary:other'])
    ).toEqual([{ threadId: PRIMARY, processId: '13' }])
  })

  it('settles a processId command on failed turn end once Codex no longer lists it', async () => {
    const delivered: unknown[] = []
    const tracker = new CodexBackgroundTaskTracker(PRIMARY, undefined, {
      deliver: (evidence) => delivered.push(...evidence),
      now: () => 10
    })
    tracker.observe(
      started('ghost-1', { source: 'unifiedExecStartup', processId: 'proc-1', command: 'sleep 9' })
    )
    tracker.observe(
      started('ghost-2', { source: 'unifiedExecStartup', processId: 'proc-2', command: 'sleep 9' })
    )
    tracker.observe(turnCompleted('turn-1', 'failed'))
    tracker.publishChildWork()
    delivered.length = 0

    let listCalls = 0
    await settlerFor(tracker, [
      () => {
        listCalls += 1
        return { data: [{ processId: 'proc-other', itemId: 'other' }], nextCursor: null }
      }
    ])()

    expect(listCalls).toBe(1)
    expect(taskIds(tracker)).toEqual([])
    expect(tracker.state).toBeNull()
    expect(tracker.relayOpenWork(false).command).toEqual([])
    expect(delivered).toEqual([
      {
        type: 'removed',
        observedAt: 10,
        handle: { idKind: 'task_id', id: 'codex-command:primary:ghost-1' }
      },
      {
        type: 'removed',
        observedAt: 10,
        handle: { idKind: 'task_id', id: 'codex-command:primary:ghost-2' }
      }
    ])
  })

  it('does not settle a new processId started or double-settle one completed while list is in flight', async () => {
    const delivered: unknown[] = []
    const tracker = new CodexBackgroundTaskTracker(PRIMARY, undefined, {
      deliver: (evidence) => delivered.push(...evidence),
      now: () => 30
    })
    tracker.observe(started('ghost', { source: 'unifiedExecStartup', processId: 'proc-1' }))
    tracker.observe(started('finishing', { source: 'unifiedExecStartup', processId: 'proc-2' }))
    tracker.observe(turnCompleted('turn-1', 'failed'))
    tracker.publishChildWork()
    delivered.length = 0

    let resolveList!: (value: unknown) => void
    const listPromise = new Promise((resolve) => {
      resolveList = resolve
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling reads only ended, backgroundTasks, prompts and connection.request.
    const session = {
      ended: false,
      backgroundTasks: tracker,
      prompts: new CodexPromptRegistry(),
      connection: { request: () => listPromise }
    } as unknown as CodexSession
    const sessions = new Map([['session', session]])
    settleCodexUnprovenCommands(sessions, 'session', session, {})

    // While the list RPC is in flight, a new command starts and one of the checked commands completes.
    tracker.observe(
      started('fresh', { source: 'unifiedExecStartup', processId: 'proc-3' }, 'turn-2')
    )
    tracker.observe({
      ...started('finishing', {
        source: 'unifiedExecStartup',
        processId: 'proc-2',
        status: 'completed'
      }),
      method: 'item/completed'
    })
    tracker.publishChildWork()
    delivered.length = 0

    resolveList({ data: [], nextCursor: null })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(taskIds(tracker)).toEqual([])
    expect(tracker.relayOpenWork(true).command).toEqual([[PRIMARY, 'fresh']])
    expect(delivered).toEqual([
      {
        type: 'removed',
        observedAt: 30,
        handle: { idKind: 'task_id', id: 'codex-command:primary:ghost' }
      }
    ])
  })
})

/** Settles against a fake connection answering each list request with the next reply. */
function settlerFor(
  tracker: CodexBackgroundTaskTracker,
  replies: ((threadId: string) => unknown)[]
): () => Promise<void> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling reads only ended, backgroundTasks, prompts and connection.request.
  const session = {
    ended: false,
    backgroundTasks: tracker,
    prompts: new CodexPromptRegistry(),
    connection: {
      request: async (_method: string, { threadId }: { threadId: string }) =>
        replies.shift()?.(threadId)
    }
  } as unknown as CodexSession
  const sessions = new Map([['session', session]])
  return async () => {
    settleCodexUnprovenCommands(sessions, 'session', session, {})
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}
