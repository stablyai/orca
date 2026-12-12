import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../../runtime/connection/types'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'

function mockBotItem(number = 42) {
  return {
    uid: 'item_uid_42',
    number,
    version: 1,
    owner: { botId: 'bot_1', name: 'coordinator' },
    chat: { id: 'chat_1', kind: 'home', title: null },
    title: 'Fix compound dispatch',
    description: '',
    doneMeans: 'PR merged and CI green',
    status: 'planned',
    closeNote: null,
    question: null,
    wait: null,
    links: [],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    lastActivityAt: 1_700_000_000_000,
    snoozedUntil: null
  }
}

function makeClient(
  handler: (method: string, params?: Record<string, unknown>) => Promise<unknown>
): RuntimeClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI worker-start handler calls only client.call.
  return {
    call: async (method: string, params?: Record<string, unknown>) => handler(method, params)
  } as unknown as RuntimeClient
}

describe('CLI orchestration worker-start --create-item-* invariants', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    process.exitCode = undefined
  })

  it('rejects invalid flag combinations before creating any bot item', async () => {
    const calls: string[] = []
    const client = makeClient(async (method) => {
      calls.push(method)
      return { result: {}, meta: { runtimeId: 'rt_1' } }
    })

    const badFlagSets: [string, [string, string | boolean][]][] = [
      [
        '--item combined with --create-item-title',
        [
          ['item', '12'],
          ['create-item-title', 'Task'],
          ['create-item-done-means', 'Done'],
          ['spec', 'Do work'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]
      ],
      [
        '--on combined with --create-item-*',
        [
          ['on', 'remote-server'],
          ['create-item-title', 'Task'],
          ['create-item-done-means', 'Done'],
          ['spec', 'Do work'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]
      ],
      [
        '--retry-request combined with --create-item-*',
        [
          ['retry-request', 'req_123'],
          ['create-item-title', 'Task'],
          ['create-item-done-means', 'Done'],
          ['spec', 'Do work'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]
      ],
      [
        'missing --create-item-done-means',
        [
          ['create-item-title', 'Task'],
          ['spec', 'Do work'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]
      ],
      [
        'missing --create-item-title',
        [
          ['create-item-done-means', 'Done'],
          ['spec', 'Do work'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]
      ],
      [
        'missing both --task and --spec',
        [
          ['create-item-title', 'Task'],
          ['create-item-done-means', 'Done'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]
      ],
      [
        'duplicate stdin - across file flags',
        [
          ['spec-file', '-'],
          ['create-item-title', 'Task'],
          ['create-item-done-means-file', '-'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]
      ],
      [
        'valueless --worktree operand',
        [
          ['create-item-title', 'Task'],
          ['create-item-done-means', 'Done'],
          ['spec', 'Do work'],
          ['worktree', true],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]
      ],
      [
        'empty --repo selector',
        [
          ['create-item-title', 'Task'],
          ['create-item-done-means', 'Done'],
          ['spec', 'Do work'],
          ['repo', ''],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]
      ]
    ]

    for (const [label, entries] of badFlagSets) {
      await expect(
        ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
          flags: new Map(entries),
          client,
          cwd: '/tmp',
          json: true
        }),
        label
      ).rejects.toBeInstanceOf(RuntimeClientError)
    }

    expect(calls.filter((method) => method === 'bots.items.add')).toEqual([])
  })

  it('creates the item, starts the worker linked to it, and returns createdItem in JSON', async () => {
    const calls: { method: string; params?: Record<string, unknown> }[] = []
    const client = makeClient(async (method, params) => {
      calls.push({ method, params })
      if (method === 'status.get') {
        return {
          id: '1',
          ok: true,
          result: { capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'bots.items.add') {
        return {
          id: '2',
          ok: true,
          result: { item: mockBotItem(42), eventId: 'e1', created: true },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'bots.items.show') {
        return {
          id: '4',
          ok: true,
          result: { item: { ...mockBotItem(42), status: 'working' }, events: [] },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'orchestration.workerStart') {
        return {
          id: '3',
          ok: true,
          result: {
            dispatchId: 'ctx_42',
            taskId: 'task_42',
            state: 'ready',
            linkedItem: { number: 42, title: 'Fix compound dispatch', chatTitle: null }
          },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      return { id: '9', ok: true, result: {}, _meta: { runtimeId: 'rt_1' } }
    })

    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logged.push(line)
    })

    await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
      flags: new Map<string, string | boolean>([
        ['create-item-title', 'Fix compound dispatch'],
        ['create-item-done-means', 'PR merged and CI green'],
        ['create-item-description', 'Details here'],
        ['spec', 'Implement the compound dispatch CLI'],
        ['agent', 'codex'],
        ['from', 'term_coord']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })

    expect(calls.find((call) => call.method === 'bots.items.add')?.params).toMatchObject({
      title: 'Fix compound dispatch',
      doneMeans: 'PR merged and CI green',
      description: 'Details here'
    })
    expect(calls.find((call) => call.method === 'orchestration.workerStart')?.params).toMatchObject(
      {
        origin: 'bot-item:42',
        spec: 'Implement the compound dispatch CLI',
        agent: 'codex'
      }
    )

    const output: {
      ok: boolean
      result: {
        dispatchId: string
        linkedItem: { number: number }
        createdItem: { number: number; uid: string; title: string; status: string }
      }
    } = JSON.parse(logged.at(-1) ?? '{}')
    expect(output.ok).toBe(true)
    expect(output.result.dispatchId).toBe('ctx_42')
    expect(output.result.linkedItem.number).toBe(42)
    expect(output.result.createdItem).toEqual({
      number: 42,
      uid: 'item_uid_42',
      title: 'Fix compound dispatch',
      status: 'in_progress'
    })
  })

  it('cancels the created item without --force when worker-start throws, and reports cleanup failures cleanly', async () => {
    const cancelCalls: Record<string, unknown>[] = []
    let failCancel = false
    const client = makeClient(async (method, params) => {
      if (method === 'bots.items.add') {
        return {
          id: '1',
          ok: true,
          result: { item: mockBotItem(77), eventId: 'e1', created: true },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'orchestration.workerStart') {
        throw new RuntimeRpcFailureError({
          id: '2',
          ok: false,
          error: { code: 'selector_not_found', message: 'No repo named missing' },
          _meta: { runtimeId: 'rt_1' }
        })
      }
      if (method === 'bots.items.cancel') {
        cancelCalls.push(params ?? {})
        if (failCancel) {
          throw new RuntimeClientError('item_has_open_work', 'Item still has open work')
        }
        return {
          id: '3',
          ok: true,
          result: { item: { ...mockBotItem(77), status: 'canceled' }, eventId: 'e2' },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      return { id: '9', ok: true, result: {}, _meta: { runtimeId: 'rt_1' } }
    })

    // Cleanup succeeds: preserves RuntimeRpcFailureError and annotates createdItem.canceled = true.
    let thrown: unknown
    try {
      await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['create-item-title', 'Fix compound dispatch'],
          ['create-item-done-means', 'PR merged and CI green'],
          ['spec', 'Implement the fix'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
    } catch (error) {
      thrown = error
    }

    expect(cancelCalls).toHaveLength(1)
    expect(cancelCalls[0]).toMatchObject({ item: '77' })
    expect(cancelCalls[0]).not.toHaveProperty('force')
    expect(thrown).toBeInstanceOf(RuntimeRpcFailureError)
    if (!(thrown instanceof RuntimeRpcFailureError)) {
      throw new Error('Expected RuntimeRpcFailureError')
    }
    expect(thrown.response.error.code).toBe('selector_not_found')
    expect(thrown.response.error.message).toContain('was canceled because worker start failed')
    expect(thrown.response.error.data).toMatchObject({
      createdItem: { number: 77, uid: 'item_uid_42', status: 'canceled', canceled: true }
    })

    // Cleanup fails: reports the still-open item and recovery hint.
    failCancel = true
    let thrownOnCancelFailure: unknown
    try {
      await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['create-item-title', 'Fix compound dispatch'],
          ['create-item-done-means', 'PR merged and CI green'],
          ['spec', 'Implement the fix'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
    } catch (error) {
      thrownOnCancelFailure = error
    }

    expect(thrownOnCancelFailure).toBeInstanceOf(RuntimeRpcFailureError)
    if (!(thrownOnCancelFailure instanceof RuntimeRpcFailureError)) {
      throw new Error('Expected RuntimeRpcFailureError')
    }
    expect(thrownOnCancelFailure.response.error.message).toContain(
      'remains open because cleanup failed'
    )
    expect(thrownOnCancelFailure.response.error.data).toMatchObject({
      createdItem: {
        number: 77,
        uid: 'item_uid_42',
        status: 'planned',
        canceled: false,
        cancelError: 'Item still has open work'
      }
    })
  })

  it('cancels the created item on failed receipt state, but never cancels outcome_unknown', async () => {
    const runWithState = async (state: 'failed' | 'outcome_unknown') => {
      const cancelCalls: unknown[] = []
      const client = makeClient(async (method, params) => {
        if (method === 'bots.items.add') {
          return {
            id: '1',
            ok: true,
            result: { item: mockBotItem(90), eventId: 'e1', created: true },
            _meta: { runtimeId: 'rt_1' }
          }
        }
        if (method === 'orchestration.workerStart') {
          return {
            id: '2',
            ok: true,
            result: {
              dispatchId: 'ctx_90',
              taskId: 'task_90',
              state,
              failedStage: 'launch',
              lastError: 'agent launch failed'
            },
            _meta: { runtimeId: 'rt_1' }
          }
        }
        if (method === 'bots.items.cancel') {
          cancelCalls.push(params)
          return {
            id: '3',
            ok: true,
            result: { item: { ...mockBotItem(90), status: 'canceled' }, eventId: 'e2' },
            _meta: { runtimeId: 'rt_1' }
          }
        }
        return { id: '9', ok: true, result: {}, _meta: { runtimeId: 'rt_1' } }
      })
      const logged: string[] = []
      vi.spyOn(console, 'log').mockImplementation((line: string) => {
        logged.push(line)
      })
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['create-item-title', 'Fix compound dispatch'],
          ['create-item-done-means', 'PR merged and CI green'],
          ['spec', 'Implement the fix'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
      const output: {
        ok: boolean
        result: { createdItem?: Record<string, unknown> }
      } = JSON.parse(logged.at(-1) ?? '{}')
      return { cancelCalls, output }
    }

    const failed = await runWithState('failed')
    expect(failed.cancelCalls).toHaveLength(1)
    expect(failed.output.result.createdItem).toMatchObject({
      number: 90,
      status: 'canceled',
      canceled: true
    })

    const unknown = await runWithState('outcome_unknown')
    expect(unknown.cancelCalls).toHaveLength(0)
    expect(unknown.output.result.createdItem).toEqual({
      number: 90,
      uid: 'item_uid_42',
      title: 'Fix compound dispatch',
      status: 'unconfirmed'
    })
  })

  it('retains the item, refreshes its status, and rewrites recovery commands to --item <n> on uncertain timeout or pending dispatch', async () => {
    const cancelCalls: unknown[] = []
    let requestShowState: 'absent' | 'pending' = 'absent'
    let showItemStatus: 'fail' | 'working' = 'fail'
    const originalCommand = [
      'orca',
      'orchestration',
      'worker-start',
      '--create-item-title',
      'Fix compound dispatch',
      '--create-item-done-means',
      'PR merged and CI green',
      '--spec',
      'Implement the fix',
      '--agent',
      'codex',
      '--from',
      'term_coord'
    ]
    const client = makeClient(async (method, params) => {
      if (method === 'bots.items.add') {
        return {
          id: '1',
          ok: true,
          result: { item: mockBotItem(55), eventId: 'e1', created: true },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'bots.items.show') {
        if (showItemStatus === 'fail') {
          throw new RuntimeClientError('runtime_timeout', 'Show timed out')
        }
        return {
          id: '4',
          ok: true,
          result: { item: { ...mockBotItem(55), status: showItemStatus }, events: [] },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'orchestration.workerStart') {
        throw new RuntimeClientError('runtime_timeout', 'Request timed out', {
          orchestrationRequestId: 'req_timeout_55',
          originalCommand
        })
      }
      if (method === 'orchestration.requestShow') {
        if (requestShowState === 'pending') {
          return {
            id: '2',
            ok: true,
            result: {
              requestId: 'req_timeout_55',
              method: 'orchestration.workerStart',
              state: 'pending',
              receipt: { accepted: { dispatchId: 'ctx_pending_55' } }
            },
            _meta: { runtimeId: 'rt_1' }
          }
        }
        return {
          id: '2',
          ok: true,
          result: { requestId: 'req_timeout_55', state: 'absent' },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'bots.items.cancel') {
        cancelCalls.push(params)
        return {
          id: '3',
          ok: true,
          result: { item: mockBotItem(55), eventId: 'e2' },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      return { id: '9', ok: true, result: {}, _meta: { runtimeId: 'rt_1' } }
    })

    // 1) Timeout with absent receipt and unreadable item status -> retain as unconfirmed, rewrite retryCommand to --item 55.
    let timeoutErr: unknown
    try {
      await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['create-item-title', 'Fix compound dispatch'],
          ['create-item-done-means', 'PR merged and CI green'],
          ['spec', 'Implement the fix'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
    } catch (error) {
      timeoutErr = error
    }

    expect(cancelCalls).toHaveLength(0)
    expect(timeoutErr).toBeInstanceOf(RuntimeClientError)
    if (!(timeoutErr instanceof RuntimeClientError)) {
      throw new Error('Expected RuntimeClientError')
    }
    expect(timeoutErr.message).toContain('--item 55')
    expect(timeoutErr.message).not.toContain('--create-item-title')
    expect(timeoutErr.data).toMatchObject({
      createdItem: { number: 55, uid: 'item_uid_42', status: 'unconfirmed', retained: true },
      recovery: {
        retryCommand: [
          'orca',
          'orchestration',
          'worker-start',
          '--spec',
          'Implement the fix',
          '--agent',
          'codex',
          '--from',
          'term_coord',
          '--item',
          '55',
          '--retry-request',
          'req_timeout_55'
        ]
      }
    })

    // 2) Timeout reconciliation finds pending accepted dispatch and refreshed item is now working -> reports in_progress.
    requestShowState = 'pending'
    showItemStatus = 'working'
    let pendingErr: unknown
    try {
      await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['create-item-title', 'Fix compound dispatch'],
          ['create-item-done-means', 'PR merged and CI green'],
          ['spec', 'Implement the fix'],
          ['agent', 'codex'],
          ['from', 'term_coord']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
    } catch (error) {
      pendingErr = error
    }

    expect(cancelCalls).toHaveLength(0)
    expect(pendingErr).toBeInstanceOf(RuntimeClientError)
    if (!(pendingErr instanceof RuntimeClientError)) {
      throw new Error('Expected RuntimeClientError')
    }
    expect(pendingErr.data).toMatchObject({
      dispatchId: 'ctx_pending_55',
      createdItem: { number: 55, uid: 'item_uid_42', status: 'in_progress', retained: true }
    })
  })

  it('refreshes item status on uncertain cleanup errors instead of reporting canceled items as open', async () => {
    let showOutcome: 'canceled' | 'fail' = 'canceled'
    const client = makeClient(async (method) => {
      if (method === 'bots.items.add') {
        return {
          id: '1',
          ok: true,
          result: { item: mockBotItem(88), eventId: 'e1', created: true },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'orchestration.workerStart') {
        throw new RuntimeRpcFailureError({
          id: '2',
          ok: false,
          error: { code: 'selector_not_found', message: 'No repo named missing' },
          _meta: { runtimeId: 'rt_1' }
        })
      }
      if (method === 'bots.items.cancel') {
        throw new RuntimeClientError('runtime_timeout', 'Cancel reply lost')
      }
      if (method === 'bots.items.show') {
        if (showOutcome === 'fail') {
          throw new RuntimeClientError('runtime_timeout', 'Show timed out')
        }
        return {
          id: '3',
          ok: true,
          result: { item: { ...mockBotItem(88), status: 'canceled' }, events: [] },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      return { id: '9', ok: true, result: {}, _meta: { runtimeId: 'rt_1' } }
    })

    const run = async () => {
      try {
        await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
          flags: new Map<string, string | boolean>([
            ['create-item-title', 'Fix compound dispatch'],
            ['create-item-done-means', 'PR merged and CI green'],
            ['spec', 'Implement the fix'],
            ['agent', 'codex'],
            ['from', 'term_coord']
          ]),
          client,
          cwd: '/tmp',
          json: true
        })
      } catch (error) {
        return error
      }
      throw new Error('Expected worker-start to throw')
    }

    // 1) Refresh confirms cancellation committed despite lost reply.
    const confirmedCanceled = await run()
    expect(confirmedCanceled).toBeInstanceOf(RuntimeRpcFailureError)
    if (!(confirmedCanceled instanceof RuntimeRpcFailureError)) {
      throw new Error('Expected RuntimeRpcFailureError')
    }
    expect(confirmedCanceled.response.error.data).toMatchObject({
      createdItem: { number: 88, status: 'canceled', canceled: true }
    })

    // 2) Refresh also fails -> report cancellation and status as unconfirmed, not open.
    showOutcome = 'fail'
    const unconfirmed = await run()
    expect(unconfirmed).toBeInstanceOf(RuntimeRpcFailureError)
    if (!(unconfirmed instanceof RuntimeRpcFailureError)) {
      throw new Error('Expected RuntimeRpcFailureError')
    }
    expect(unconfirmed.response.error.message).toContain('cancellation is unconfirmed')
    expect(unconfirmed.response.error.message).not.toContain('remains open')
    expect(unconfirmed.response.error.data).toMatchObject({
      createdItem: { number: 88, status: 'unconfirmed', cancelError: 'Cancel reply lost' }
    })
    expect(unconfirmed.response.error.data).not.toHaveProperty('createdItem.canceled')
  })
})
