import { describe, expect, it } from 'vitest'
import { createAgentStatusStore } from '../../../../shared/agent-status/store/agent-status-store'
import { createAgentChildWorkAdmission } from '../../../../shared/agent-status/child-work/agent-status-child-work-admission'
import { reconcileAgentChildWorkEvidence } from '../../../../shared/agent-status/child-work/agent-status-child-work-reconciliation'
import { makeStructuredAgentStatusSubject } from '../../../../shared/agent-status/contracts/agent-status-subject'
import type { AgentChildWorkReconcileOutcome } from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence-admission'
import { CodexAppServerTimeoutError } from '../../app-server/codex-app-server-request-error'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { CodexBackgroundTaskTracker } from './codex-background-task-tracker'
import { resolveCodexSubagentEfforts } from './codex-subagent-effort'

const PRIMARY = 'thread-primary'

function subAgentStarted(id: string, reasoningEffort: string, model = 'gpt-6.3-astra') {
  return {
    method: 'item/completed',
    threadId: PRIMARY,
    params: {
      turnId: 'turn-parent-1',
      item: {
        type: 'subAgentActivity',
        id: `call-${id}`,
        kind: 'started',
        agentThreadId: id,
        agentPath: `/root/${id}`,
        model,
        reasoningEffort
      }
    }
  }
}

function childTurn(
  threadId: string,
  method: 'turn/started' | 'turn/completed',
  status = method === 'turn/started' ? 'inProgress' : 'completed'
) {
  return { method, threadId, params: { turn: { id: `turn-${threadId}`, status } } }
}

function createHarness(request: (method: string, params: unknown) => Promise<unknown>) {
  const parent = makeStructuredAgentStatusSubject(
    { executionHostId: 'local', wslDistro: null, workspaceId: '/folder', workspaceKind: 'folder' },
    'session-1'
  )
  const store = createAgentStatusStore({ epoch: 'subagent-effort', mode: 'authority' })
  store.applyMutation({ parent: { subject: parent } })
  let nextId = 0
  const admission = createAgentChildWorkAdmission(store, {
    mintChildWorkId: () => `child-${++nextId}`
  })
  const outcomes: AgentChildWorkReconcileOutcome[] = []
  let now = 100
  const tracker = new CodexBackgroundTaskTracker(PRIMARY, undefined, {
    now: () => (now += 10),
    deliver: (evidence) => {
      outcomes.push(
        reconcileAgentChildWorkEvidence({ store, admission, parent, evidence, provider: 'codex' })
      )
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolving reads only ended, backgroundTasks and connection.request.
  const session = {
    ended: false,
    backgroundTasks: tracker,
    connection: { request }
  } as unknown as CodexSession
  const sessions = new Map([['session-1', session]])
  return {
    tracker,
    session,
    sessions,
    outcomes,
    children: () => store.getChildren(parent),
    resolve: () => resolveCodexSubagentEfforts(sessions, 'session-1', session, {})
  }
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe('Codex subagent configured effort resolution', () => {
  it('withholds disabled until thread/read settles, preserves genuine disabled, and skips unambiguous spawns', async () => {
    const requested: string[] = []
    const pending = new Map<string, (reply: unknown) => void>()
    const h = createHarness((_method, params) => {
      const id = String(readRecord(params).threadId)
      requested.push(id)
      return new Promise((resolve) => pending.set(id, resolve))
    })

    // Historical / turnless spawns never trigger thread/read until they actually start a turn.
    h.tracker.observe(subAgentStarted('child-later', 'disabled'))
    h.resolve()
    expect(requested).toEqual([])

    // Non-current session must not drop pending ids before sessions.set().
    h.sessions.delete('session-1')
    h.tracker.observe(subAgentStarted('child-persistent', 'disabled'))
    h.tracker.observe(childTurn('child-persistent', 'turn/started'))
    h.resolve()
    expect(requested).toEqual([])

    h.sessions.set('session-1', h.session)
    h.tracker.observe(subAgentStarted('child-persistent', 'disabled'))
    h.tracker.observe(subAgentStarted('child-disabled', 'disabled', 'custom-model'))
    h.tracker.observe(subAgentStarted('child-cancelled', 'disabled'))
    h.tracker.observe({
      method: 'item/completed',
      threadId: PRIMARY,
      params: {
        turnId: 'turn-parent-1',
        item: {
          type: 'collabAgentToolCall',
          id: 'spawn-cancelled',
          tool: 'spawnAgent',
          status: 'completed',
          receiverThreadIds: ['child-cancelled'],
          reasoningEffort: 'persistent'
        }
      }
    })
    h.tracker.observe(subAgentStarted('child-high', 'high'))
    h.tracker.observe(subAgentStarted('child-none', 'none', 'custom-model'))
    for (const id of ['child-disabled', 'child-cancelled', 'child-high', 'child-none']) {
      h.tracker.observe(childTurn(id, 'turn/started'))
    }
    h.tracker.publishChildWork()
    h.resolve()

    expect(requested).toEqual(['child-persistent', 'child-disabled'])
    // A previously turnless child resolves once its turn actually starts later.
    h.tracker.observe(childTurn('child-later', 'turn/started'))
    h.tracker.publishChildWork()
    h.resolve()
    expect(requested).toEqual(['child-persistent', 'child-disabled', 'child-later'])
    expect(h.children().map((c) => [c.description, c.effort])).toEqual([
      ['child-persistent', undefined],
      ['child-disabled', undefined],
      ['child-cancelled', 'persistent'],
      ['child-high', 'high'],
      ['child-none', 'none'],
      ['child-later', undefined]
    ])

    pending.get('child-persistent')!({ thread: { reasoningEffort: 'persistent' } })
    pending.get('child-disabled')!({ thread: { reasoningEffort: 'disabled' } })
    pending.get('child-later')!({ thread: { reasoningEffort: 'persistent' } })
    await flush()

    expect(h.children().map((c) => [c.description, c.effort])).toEqual([
      ['child-persistent', 'persistent'],
      ['child-disabled', 'disabled'],
      ['child-cancelled', 'persistent'],
      ['child-high', 'high'],
      ['child-none', 'none'],
      ['child-later', 'persistent']
    ])
  })

  it('updates an already-failed child without clobbering state or double-reporting failure', async () => {
    let release!: (reply: unknown) => void
    const h = createHarness(() => new Promise((resolve) => (release = resolve)))

    h.tracker.observe(subAgentStarted('child-fast', 'disabled'))
    h.tracker.observe(childTurn('child-fast', 'turn/started'))
    h.tracker.observe({
      method: 'thread/tokenUsage/updated',
      threadId: 'child-fast',
      params: { threadId: 'child-fast', tokenUsage: { total: { totalTokens: 420 } } }
    })
    h.tracker.observe({
      method: 'item/completed',
      threadId: 'child-fast',
      params: {
        turnId: 'turn-child-fast',
        item: { type: 'agentMessage', id: 'm1', text: 'Failed check.' }
      }
    })
    h.tracker.observe(childTurn('child-fast', 'turn/completed', 'failed'))
    h.tracker.publishChildWork()
    h.resolve()

    const before = h.children()[0]
    expect(before).toMatchObject({
      state: 'done',
      outcome: 'failed',
      lastMessage: 'Failed check.',
      totalTokens: 420
    })
    expect(before?.effort).toBeUndefined()

    release({ thread: { reasoningEffort: 'persistent' } })
    await flush()

    expect(h.children()[0]).toMatchObject({
      state: 'done',
      outcome: 'failed',
      lastMessage: 'Failed check.',
      totalTokens: 420,
      settledAt: before?.settledAt,
      effort: 'persistent'
    })
    const failureEvents = h.outcomes.flatMap((outcome) => outcome.failures ?? [])
    expect(failureEvents).toHaveLength(1)

    // Deferred ambiguous effort arriving after turn/completed still resolves for a seen-live child.
    let releaseDeferred!: (reply: unknown) => void
    const deferred = createHarness(() => new Promise((resolve) => (releaseDeferred = resolve)))
    deferred.tracker.observe({
      method: 'item/started',
      threadId: PRIMARY,
      params: {
        turnId: 'turn-parent-1',
        item: {
          type: 'collabAgentToolCall',
          id: 'spawn-deferred',
          tool: 'spawnAgent',
          status: 'inProgress',
          receiverThreadIds: ['child-deferred']
        }
      }
    })
    deferred.tracker.observe(childTurn('child-deferred', 'turn/started'))
    deferred.tracker.observe(childTurn('child-deferred', 'turn/completed'))
    deferred.tracker.observe(subAgentStarted('child-deferred', 'disabled'))
    deferred.tracker.publishChildWork()
    deferred.resolve()
    releaseDeferred({ thread: { reasoningEffort: 'persistent' } })
    await flush()
    expect(deferred.children()[0]?.effort).toBe('persistent')
  })

  it('falls back to disabled on read failure, ignores ended sessions, and caps concurrency at 8', async () => {
    let active = 0
    let maxActive = 0
    const requested: string[] = []
    const releases: (() => void)[] = []
    const h = createHarness((_method, params) => {
      const id = String(readRecord(params).threadId)
      requested.push(id)
      if (id === 'child-fail') {
        return Promise.reject(new CodexAppServerTimeoutError('timed out'))
      }
      if (id === 'child-null') {
        return Promise.resolve({ thread: { reasoningEffort: null } })
      }
      return new Promise((resolve) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        releases.push(() => {
          active -= 1
          resolve({ thread: { reasoningEffort: 'persistent' } })
        })
      })
    })

    for (const id of [
      'child-fail',
      'child-null',
      ...Array.from({ length: 12 }, (_, i) => `b-${i}`)
    ]) {
      h.tracker.observe(subAgentStarted(id, 'disabled'))
      h.tracker.observe(childTurn(id, 'turn/started'))
      h.tracker.publishChildWork()
      h.resolve()
    }
    // Settle a queued child before a worker slot opens; it must skip thread/read.
    h.tracker.observe({
      method: 'item/completed',
      threadId: PRIMARY,
      params: {
        turnId: 'turn-parent-1',
        item: {
          type: 'collabAgentToolCall',
          id: 'spawn-b-11',
          tool: 'spawnAgent',
          status: 'completed',
          receiverThreadIds: ['b-11'],
          reasoningEffort: 'persistent'
        }
      }
    })
    h.tracker.publishChildWork()
    await flush()
    expect(maxActive).toBe(8)
    while (releases.length > 0) {
      releases.shift()!()
      await flush()
    }

    expect(requested).not.toContain('b-11')
    const byId = new Map(h.children().map((c) => [c.description, c.effort]))
    expect(byId.get('child-fail')).toBe('disabled')
    expect(byId.get('child-null')).toBe('disabled')
    expect(byId.get('b-11')).toBe('persistent')

    let releaseLate!: (reply: unknown) => void
    const ended = createHarness(() => new Promise((resolve) => (releaseLate = resolve)))
    ended.tracker.observe(subAgentStarted('child-ended', 'disabled'))
    ended.tracker.observe(childTurn('child-ended', 'turn/started'))
    ended.tracker.publishChildWork()
    ended.resolve()
    ended.session.ended = true
    const beforeCount = ended.outcomes.length
    releaseLate({ thread: { reasoningEffort: 'persistent' } })
    await flush()
    expect(ended.outcomes.length).toBe(beforeCount)
  })
})
