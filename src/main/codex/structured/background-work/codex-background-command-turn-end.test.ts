import { describe, expect, it } from 'vitest'
import {
  CodexAppServerRequestError,
  CodexAppServerTimeoutError,
  CodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-request-error'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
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

function turnCompleted(turnId = 'turn-1') {
  return {
    method: 'turn/completed',
    threadId: PRIMARY,
    params: { turn: { id: turnId, status: 'completed' } }
  }
}

function taskIds(tracker: CodexBackgroundTaskTracker): string[] {
  return tracker.state?.tasks?.map((task) => task.id) ?? []
}

describe('Codex commands that outlive their turn', () => {
  it('ends a command without a process ID once Codex no longer lists it, keeping listed ones', () => {
    const tracker = new CodexBackgroundTaskTracker(PRIMARY)
    tracker.observe(started('dropped'))
    tracker.observe(started('approved-server'))
    tracker.observe(
      started('unified', { source: 'unifiedExecStartup', processId: 'proc-1', command: 'sleep 9' })
    )
    tracker.observe(turnCompleted())
    const unproven = tracker.takeUnprovenCommands()
    expect([...unproven]).toEqual([[PRIMARY, ['dropped', 'approved-server']]])
    expect(tracker.takeUnprovenCommands().size).toBe(0)
    tracker.drainChildWorkEvidence(1)

    tracker.endUnlisted(PRIMARY, unproven.get(PRIMARY) ?? [], new Set(['approved-server']))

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

  it('needs no check when every surviving command has a process ID', () => {
    const tracker = new CodexBackgroundTaskTracker(PRIMARY)
    tracker.observe(started('unified', { source: 'unifiedExecStartup', processId: 'proc-1' }))
    tracker.observe(turnCompleted())
    expect(tracker.takeUnprovenCommands().size).toBe(0)
  })

  it('leaves a command backgrounded after the list was asked for to the next answer', () => {
    const tracker = new CodexBackgroundTaskTracker(PRIMARY)
    tracker.observe(started('dropped'))
    tracker.observe(turnCompleted())
    const firstAsk = tracker.takeUnprovenCommands().get(PRIMARY) ?? []
    tracker.observe(started('approved-server', {}, 'turn-2'))
    tracker.observe(turnCompleted('turn-2'))

    tracker.endUnlisted(PRIMARY, firstAsk, new Set())

    expect(taskIds(tracker)).toEqual(['codex-command:primary:approved-server'])
    expect([...tracker.takeUnprovenCommands()]).toEqual([[PRIMARY, ['approved-server']]])
  })

  it('asks again on the next frame after the list times out', async () => {
    const tracker = trackerWithDroppedCommand()
    const replies: (() => unknown)[] = [
      () => {
        throw new CodexAppServerTimeoutError('codex app-server list exceeded 10000ms')
      },
      () => ({ data: [], nextCursor: null })
    ]
    const settle = settlerFor(tracker, replies)

    await settle()
    expect(taskIds(tracker)).toEqual(['codex-command:primary:dropped'])

    await settle()
    expect(taskIds(tracker)).toEqual([])
    expect(replies).toEqual([])
  })

  it('keeps the command when this Codex cannot list background terminals', async () => {
    const tracker = trackerWithDroppedCommand()
    await settlerFor(tracker, [
      () => {
        throw new CodexAppServerUnsupportedError('codex app-server does not support the list')
      }
    ])()
    expect(taskIds(tracker)).toEqual(['codex-command:primary:dropped'])
    expect(tracker.takeUnprovenCommands().size).toBe(0)
  })

  it('ends the command once its thread is no longer loaded', async () => {
    const tracker = trackerWithDroppedCommand()
    await settlerFor(tracker, [
      () => {
        throw new CodexAppServerRequestError(
          'thread/backgroundTerminals/list',
          -32600,
          'codex app-server thread/backgroundTerminals/list failed: thread not found'
        )
      }
    ])()
    expect(taskIds(tracker)).toEqual([])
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
})

function trackerWithDroppedCommand(): CodexBackgroundTaskTracker {
  const tracker = new CodexBackgroundTaskTracker(PRIMARY)
  tracker.observe(started('dropped'))
  tracker.observe(turnCompleted())
  return tracker
}

/** Settles against a fake connection answering each list request with the next reply. */
function settlerFor(
  tracker: CodexBackgroundTaskTracker,
  replies: (() => unknown)[]
): () => Promise<void> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling reads only ended, backgroundTasks and connection.request.
  const session = {
    ended: false,
    backgroundTasks: tracker,
    connection: { request: async () => replies.shift()?.() }
  } as unknown as CodexSession
  const sessions = new Map([['session', session]])
  return async () => {
    settleCodexUnprovenCommands(sessions, 'session', session, {})
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}
