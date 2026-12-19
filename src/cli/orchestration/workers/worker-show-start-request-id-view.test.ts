import { describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_OBSERVATION_HANDLERS } from './worker-observation-handlers'

describe('CLI worker-show exposes worker-start request ID (#35691)', () => {
  it('surfaces requestId in concise JSON, concise text, and --full text views from worker.requestId or dispatch_input effects', async () => {
    const client = new RuntimeClient('fixture')
    const requestId = 'req_cli_worker_show_1'
    vi.spyOn(client, 'call').mockResolvedValue({
      ok: true,
      id: 'show_1',
      _meta: { runtimeId: 'fixture' },
      result: {
        dispatch: { id: 'ctx_1', taskId: 'task_1', status: 'pending', followUpOf: null },
        worker: {
          dispatchId: 'ctx_1',
          state: 'start_unknown',
          stage: 'turn_start_unobserved',
          agentTerminalHandle: 'term_worker',
          effects: [
            {
              kind: 'dispatch_input',
              role: 'agent',
              id: 'term_worker',
              state: 'turn_unobserved',
              requestId
            }
          ]
        }
      }
    })
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    const show = ORCHESTRATION_WORKER_OBSERVATION_HANDLERS['orchestration worker-show']
    try {
      await show({ client, flags: new Map([['dispatch', 'ctx_1']]), cwd: '.', json: true })
      expect(JSON.parse(String(output.mock.lastCall?.[0] ?? '')).result.requestId).toBe(requestId)

      await show({ client, flags: new Map([['dispatch', 'ctx_1']]), cwd: '.', json: false })
      expect(output.mock.lastCall?.[0]).toContain(`requestId=${requestId}`)

      await show({
        client,
        flags: new Map<string, string | boolean>([
          ['dispatch', 'ctx_1'],
          ['full', true]
        ]),
        cwd: '.',
        json: false
      })
      expect(output.mock.lastCall?.[0]).toContain(`Request: ${requestId}`)
    } finally {
      output.mockRestore()
    }
  })
})
