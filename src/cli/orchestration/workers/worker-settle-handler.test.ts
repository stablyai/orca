import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_TERMINAL_HANDLERS } from './worker-terminal-handlers'

describe('CLI orchestration worker-settle', () => {
  afterEach(() => vi.restoreAllMocks())

  it('forwards the coordinator settlement and renders its receipt', async () => {
    const calls: { method: string; params: Record<string, unknown> | undefined }[] = []
    const receipt = {
      dispatchId: 'ctx_1',
      taskId: 'task_1',
      outcome: 'succeeded',
      state: 'succeeded',
      alreadySettled: false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    const client = {
      call: async (method: string, params?: Record<string, unknown>) => {
        calls.push({ method, params })
        return { result: receipt, meta: { runtimeId: 'rt_cli' } }
      }
    } as unknown as RuntimeClient
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    await ORCHESTRATION_WORKER_TERMINAL_HANDLERS['orchestration worker-settle']({
      flags: new Map<string, string | boolean>([
        ['dispatch', 'ctx_1'],
        ['outcome', 'succeeded'],
        ['result', 'review passed'],
        ['from', 'term_coord']
      ]),
      client,
      cwd: '/tmp',
      json: true
    })
    expect(calls).toEqual([
      {
        method: 'orchestration.workerSettle',
        params: {
          dispatch: 'ctx_1',
          outcome: 'succeeded',
          result: 'review passed',
          from: 'term_coord'
        }
      }
    ])
    expect(JSON.parse(output.mock.calls[0]?.[0] ?? '{}')).toMatchObject({
      ok: true,
      result: receipt
    })
  })

  it('refuses an invalid outcome before calling the runtime', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal never calls client.call.
    const client = {
      call: vi.fn()
    } as unknown as RuntimeClient
    await expect(
      ORCHESTRATION_WORKER_TERMINAL_HANDLERS['orchestration worker-settle']({
        flags: new Map<string, string | boolean>([
          ['dispatch', 'ctx_1'],
          ['outcome', 'stopped'],
          ['result', 'review passed'],
          ['from', 'term_coord']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(client.call).not.toHaveBeenCalled()
  })
})
