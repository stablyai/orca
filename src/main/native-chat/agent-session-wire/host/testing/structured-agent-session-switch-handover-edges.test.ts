import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentSessionExecutionOptions } from '../../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionTargetSelection } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { queueBatchCompatibility } from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import { OrchestrationDb } from '../../../../runtime/orchestration/db/orchestration-db'
import { structuredWorkerOwesWork } from '../../../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-custody'
import {
  structuredWorkerHostScope,
  structuredWorkerProcessIncarnation
} from '../../../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  gate.released = true
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

async function createRig(
  overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}
): Promise<QueuedMessageTestRig> {
  const { hostDeps, ...rest } = overrides
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...rest,
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
      ...hostDeps
    }
  })
  return rig
}

async function appendAssistantReply(
  current: QueuedMessageTestRig,
  text: string,
  turnId: string
): Promise<void> {
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-reply` },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
}

async function listDividers(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail', limit: 200 })
  if (!page.ok) {
    throw new Error('expected history page')
  }
  return page.page.items.filter(
    (item) =>
      item.body.kind === 'status' &&
      item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
  )
}

async function card(current: QueuedMessageTestRig, messageId: string) {
  const journal = current.host.collaboratorsForTests().sessions.get(SESSION)?.journal
  return journal ? journal.queuedMessages.get(messageId) : null
}

function dispatchedText(call: [unknown, ...unknown[]]): string {
  return JSON.stringify(call[0])
}

describe('send-bound in-chat switching edge invariants', () => {
  it('Send all on an unpaused chat holds later runs when Run 0 fails account lookup, then drains on Retry', async () => {
    let codexFails = true
    const current = await createRig({
      hostDeps: {
        resolveSwitchAccountHome: async (agent) => {
          if (agent === 'codex') {
            if (codexFails) {
              throw new Error('Codex account unavailable')
            }
            return codexHome
          }
          return claudeHome
        }
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')

    // Create a returned Claude card (fail start once), then a returned Codex card (ahead at head) on an unpaused chat.
    await current.host.close(SESSION, 'evict')
    current.failNextStart(new AgentSessionAcquisitionRefusal('Transient offline', 'notSignedIn'))
    const c2 = await current.send('Batch Claude', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'claude' }
    }).result
    const c2Id = c2.ok && 'submission' in c2.value ? c2.value.clientMessageId : ''
    await eventually(async () =>
      expect(await card(current, c2Id)).toMatchObject({ state: 'returned' })
    )

    // Ensure the chat has no active queue pause before creating the returned Codex card.
    const lift = await current.send('Unpause chat', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence
    }).result
    expect(lift).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThanOrEqual(2))
    await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'lift')

    const c1 = await current.send('Batch Codex', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'codex' }
    }).result
    const c1Id = c1.ok && 'submission' in c1.value ? c1.value.clientMessageId : ''
    await eventually(async () =>
      expect(await card(current, c1Id)).toMatchObject({ state: 'returned' })
    )

    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!page.ok || !page.page.queuedMessages || page.page.queuedMessages.length !== 2) {
      throw new Error('expected two returned cards')
    }
    expect(page.page.queuedMessages.map((entry) => entry.messageId)).toEqual([c1Id, c2Id])
    expect(page.page.queuePause).toBeNull()

    // Send all on [Codex, Claude] while Codex lookup fails: Claude Run 1 must stay waiting instead of running out of order.
    const batch = {
      revision: page.page.queuedMessages[0]!.batchRevision!,
      messageIds: page.page.queuedMessages.map((entry) => entry.messageId)
    }
    const before = current.dispatch.mock.calls.length
    const clientMessageId = hostTestOperationId()
    expect(
      await current.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
        envelope: {
          ...current.envelope({ batch }, 'agentSession.queuedMessagesSendAll', clientMessageId),
          expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
        },
        batch
      })
    ).toMatchObject({ ok: true, value: { clientMessageId } })

    await eventually(async () => {
      expect(await card(current, c1Id)).toMatchObject({ state: 'returned' })
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    })
    // ast-grep-ignore: test-no-real-time-wait -- proving no out-of-order drain happens needs a short window.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(current.dispatch.mock.calls).toHaveLength(before)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await card(current, c2Id)).toMatchObject({ state: 'waiting' })

    // Once Codex succeeds on Retry, Claude Run 1 drains automatically right after Codex finishes.
    codexFails = false
    expect(await current.sendNow(c1Id)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    await current.settleAccepted(
      current.dispatch.mock.calls[before]![0].clientMessageId,
      'codex-ok'
    )

    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(dispatchedText(current.dispatch.mock.calls[before + 1]!)).toContain('Batch Claude')
  })

  it('reopened chat starts a fresh account lookup instead of reusing a closed session flight', async () => {
    let rejectStale: ((err: Error) => void) | undefined
    let call = 0
    const current = await createRig({
      hostDeps: {
        resolveSwitchAccountHome: () => {
          call += 1
          if (call === 1) {
            return new Promise<typeof codexHome>((_resolve, reject) => {
              rejectStale = reject
            })
          }
          return Promise.resolve(codexHome)
        }
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')

    const s1 = await current.send('First session Codex', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(s1).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(call).toBe(1))

    await current.host.close(SESSION, 'evict')
    const before = current.dispatch.mock.calls.length
    const s2 = await current.send('Reopened session Codex', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'codex' }
    }).result
    expect(s2).toMatchObject({ ok: true, value: { submission: {} } })
    rejectStale?.(new Error('stale failure from closed session'))

    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(call).toBe(2)
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })

  it('immediate same-agent sends apply explicit targetSelection.options and preserve captured options on recovery', async () => {
    const current = await createRig({
      probeOwner: async () => ({ outcome: 'pid-absent' })
    })
    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: current.store.getConversation(SESSION)!.currentFence,
      options: { model: 'claude-opus-4-8' },
      now: 1_700_000_000_000
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    const before = current.dispatch.mock.calls.length

    const sent = await current.send('Use Sonnet explicitly', undefined, {
      targetSelection: { agent: 'claude', options: { model: 'claude-sonnet-5-5' } }
    }).result
    expect(sent).toMatchObject({
      ok: true,
      value: { submission: { options: { model: 'claude-sonnet-5-5' } } }
    })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe(
      'claude-sonnet-5-5'
    )
    await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'sonnet')

    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: current.store.getConversation(SESSION)!.currentFence,
      options: { model: 'claude-sonnet-5-5' },
      now: 1_700_000_000_001
    })
    await current.host.close(SESSION, 'evict')
    current.failNextStart(new AgentSessionAcquisitionRefusal('Offline', 'notSignedIn'))
    const failed = await current.send('Preserve captured options', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'claude' }
    }).result
    const failedId = failed.ok && 'submission' in failed.value ? failed.value.clientMessageId : ''
    await eventually(async () =>
      expect(await card(current, failedId)).toMatchObject({
        state: 'returned',
        options: { model: 'claude-sonnet-5-5' },
        targetSelection: { agent: 'claude' }
      })
    )
  })

  it('queueBatchCompatibility discards outgoing card.options after an in-batch switch without blocking Send all', () => {
    const mk = (
      id: string,
      options: AgentSessionExecutionOptions | undefined,
      targetSelection?: StructuredAgentSessionTargetSelection
    ) => ({
      messageId: id,
      body: {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: id }]
      },
      holdReason: null,
      queuedAt: { epoch: 'e1', sequence: 1 },
      ...(options ? { options } : {}),
      ...(targetSelection ? { targetSelection } : {})
    })
    const withExplicit = queueBatchCompatibility(
      [
        mk(
          'c1',
          { model: 'claude-opus-4-8' },
          { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
        ),
        mk('c2', { model: 'claude-opus-4-8' })
      ],
      undefined,
      'claude'
    )
    expect(withExplicit).not.toHaveProperty('block')
    if ('runs' in withExplicit) {
      expect(withExplicit.runs).toHaveLength(1)
      expect(withExplicit.runs[0]!.cards.map((c) => c.messageId)).toEqual(['c1', 'c2'])
      expect(withExplicit.runs[0]!.options).toEqual({ model: 'gpt-6.2-sol' })
    }

    const withOmitted = queueBatchCompatibility(
      [
        mk('c1', { model: 'claude-opus-4-8' }, { agent: 'codex' }),
        mk('c2', { model: 'claude-opus-4-8' })
      ],
      undefined,
      'claude'
    )
    expect(withOmitted).not.toHaveProperty('block')
    if ('runs' in withOmitted) {
      expect(withOmitted.runs).toHaveLength(1)
      expect(withOmitted.runs[0]!.options).toBeNull()
    }
  })

  it('switching back to fromProvider on a different account still tombstones the unaccepted switch divider', async () => {
    const claudeAccountB = {
      variable: 'CLAUDE_CONFIG_DIR',
      path: '/private-fixture/claude-b'
    } as const
    const current = await createRig({
      hostDeps: {
        resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeAccountB)
      }
    })
    const first = await current.workingSend()
    await appendAssistantReply(current, 'History on Claude A.', 'turn-1')
    await current.settleAccepted(first, 'first')

    current.failNextStart(new AgentSessionAcquisitionRefusal('Codex offline', 'notSignedIn'))
    const toCodex = await current.send('Try Codex', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(toCodex).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(async () => expect(await listDividers(current)).toHaveLength(1))

    const before = current.dispatch.mock.calls.length
    const back = await current.send('Back on Claude B', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'claude' }
    }).result
    expect(back).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('structuredWorkerOwesWork uses the incarnation/status index across 1000 unrelated dispatches and gate-off skips custody', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const insertTask = db.db.prepare(
        `INSERT INTO tasks(id, run_id, spec, status) VALUES (?, 'legacy', 'spec', 'dispatched')`
      )
      const insertDispatch = db.db.prepare(
        `INSERT INTO dispatch_contexts(id, run_id, task_id, status, process_incarnation) VALUES (?, 'legacy', ?, 'dispatched', ?)`
      )
      db.db.exec('BEGIN')
      for (let i = 0; i < 1000; i += 1) {
        insertTask.run(`task-${i}`)
        insertDispatch.run(`disp-${i}`, `task-${i}`, `other-incarnation-${i}`)
      }
      db.db.exec('COMMIT')

      const plan = db.db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT 1 FROM dispatch_contexts
            WHERE process_incarnation = ? AND status IN ('pending', 'dispatched') LIMIT 1`
        )
        .all('target-incarnation')
        .map((row) => ('detail' in row && typeof row.detail === 'string' ? row.detail : ''))
        .join('\n')
      expect(plan).toContain('idx_dispatch_contexts_incarnation_status')

      const hasOpenDispatch = vi.fn((record: Parameters<typeof structuredWorkerOwesWork>[1]) =>
        structuredWorkerOwesWork(db, record)
      )
      const current = await createRig({ hostDeps: { hasOpenDispatch } })
      const record = current.store.getRecord(SESSION)!
      const hostScope = structuredWorkerHostScope(record.location)!
      const incarnation = structuredWorkerProcessIncarnation(SESSION)
      db.db
        .prepare(
          `INSERT INTO worker_terminal_resources(
            id, owner_dispatch_id, origin_dispatch_id, terminal_handle,
            ownership_state, release_state, host_scope, process_incarnation
          ) VALUES ('res-1', 'disp-0', 'disp-0', 'term-1', 'owned', 'not_requested', ?, ?)`
        )
        .run(JSON.stringify(hostScope), incarnation)

      const first = await current.workingSend()
      await current.settleAccepted(first, 'first')
      hasOpenDispatch.mockClear()

      gate.released = false
      const gateOffSend = await current.send('Gate off pick', undefined, {
        targetSelection: { agent: 'codex' }
      }).result
      expect(gateOffSend).toMatchObject({ ok: true, value: { submission: {} } })
      expect(hasOpenDispatch).not.toHaveBeenCalled()
      await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThanOrEqual(2))
      await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'off')

      gate.released = true
      expect(structuredWorkerOwesWork(db, record)).toBe(false)

      insertTask.run('task-own')
      insertDispatch.run('disp-own', 'task-own', incarnation)
      expect(structuredWorkerOwesWork(db, record)).toBe(true)
      const queuedPick = await current.send('Queued while owed', undefined, {
        targetSelection: { agent: 'codex' }
      }).result
      expect(queuedPick).toMatchObject({ ok: true, value: { queued: {} } })
    } finally {
      db.close()
    }
  })
})
