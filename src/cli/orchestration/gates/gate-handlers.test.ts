import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../../dispatch/dispatch'
import { RuntimeClientError } from '../../runtime/connection/types'
import { ORCHESTRATION_GATE_HANDLERS } from './gate-handlers'

function createContext(flags: Record<string, string | boolean>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const client = {
    call: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      return { ok: true, result: { gates: [], count: 0, runId: 'run_1' } }
    })
  } as unknown as HandlerContext['client']

  return {
    calls,
    ctx: {
      client,
      flags: new Map(Object.entries(flags)),
      json: true,
      cwd: process.cwd(),
      positionals: []
    } as unknown as HandlerContext
  }
}

describe('orchestration gate-list CLI flag validation', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])('rejects blank --run (%s) before any RPC call', async (_label, run) => {
    const { ctx, calls } = createContext({ run })
    await expect(ORCHESTRATION_GATE_HANDLERS['orchestration gate-list'](ctx)).rejects.toThrowError(
      new RuntimeClientError('invalid_argument', 'Missing value for --run')
    )
    expect(calls).toHaveLength(0)
  })

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])('rejects blank --task (%s) before any RPC call', async (_label, task) => {
    const { ctx, calls } = createContext({ run: 'run_1', task })
    await expect(ORCHESTRATION_GATE_HANDLERS['orchestration gate-list'](ctx)).rejects.toThrowError(
      new RuntimeClientError('invalid_argument', 'Missing value for --task')
    )
    expect(calls).toHaveLength(0)
  })

  it.each([
    ['empty string', ''],
    ['whitespace only', '   ']
  ])('rejects blank --status (%s) before any RPC call', async (_label, status) => {
    const { ctx, calls } = createContext({ run: 'run_1', status })
    await expect(ORCHESTRATION_GATE_HANDLERS['orchestration gate-list'](ctx)).rejects.toThrowError(
      new RuntimeClientError('invalid_argument', 'Missing value for --status')
    )
    expect(calls).toHaveLength(0)
  })

  it('forwards valid --run, --task, and --status filters to orchestration.gateList', async () => {
    const { ctx, calls } = createContext({ run: 'run_1', task: 'task_7', status: 'pending' })
    await ORCHESTRATION_GATE_HANDLERS['orchestration gate-list'](ctx)
    expect(calls).toEqual([
      {
        method: 'orchestration.gateList',
        params: expect.objectContaining({
          run: 'run_1',
          task: 'task_7',
          status: 'pending'
        })
      }
    ])
  })
})
