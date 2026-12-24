import { formatMessageViewText } from '../messages/message-agent-views'
import { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_OBSERVATION_HANDLERS } from './worker-observation-handlers'
import { describe, expect, it, vi } from 'vitest'
import { formatAgentFieldsText } from '../agent-view'
import { WORKER_SHOW_VIEW } from './worker-agent-views'
import type { WorkerShowResult } from './worker-view-results'

// worker-show for a settled predecessor whose terminal row its follow-up now owns and runs.
const handedOn: WorkerShowResult = {
  dispatch: { id: 'ctx_pred', taskId: 'task_1', status: 'completed', followUpOf: null },
  worker: { state: 'succeeded', stage: 'process_exited', agentTerminalHandle: 'term_shared' },
  terminalResource: { releaseState: 'not_requested', terminalHandle: 'term_shared' },
  handedOnTo: 'ctx_next'
}

describe('default worker-show view of a handed-on predecessor', () => {
  it('names the follow-up and never shows its terminal release state as this worker’s', () => {
    const fields = WORKER_SHOW_VIEW.fields(handedOn)
    expect(fields.handedOnTo).toBe('ctx_next')
    expect(fields.terminalState).toBeUndefined()
    expect(fields.terminal).toBeUndefined()
    const text = formatAgentFieldsText(fields)
    expect(text).toContain('handedOnTo=ctx_next')
    expect(text).not.toContain('not_requested')
  })
})

it('shows admitted choices separately from launch in concise and full output', async () => {
  const client = new RuntimeClient('fixture')
  const configured = { model: 'opus', effort: 'high', ultracode: true }
  const runtime = { source: 'admitted', model: 'fallback', effort: 'medium', ultracode: false }
  const startOptions = { launch: { requested: configured, effective: configured }, runtime }
  vi.spyOn(client, 'call').mockResolvedValue({
    result: { ...handedOn, worker: { ...handedOn.worker, startOptions } },
    ok: true,
    id: 'show',
    _meta: { runtimeId: 'fixture' }
  })
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const flags = new Map<string, string | boolean>([['dispatch', 'ctx_pred']])
    const show = ORCHESTRATION_WORKER_OBSERVATION_HANDLERS['orchestration worker-show']
    for (const full of [false, true]) {
      if (full) {
        flags.set('full', true)
      }
      await show({ client, flags, cwd: '.', json: false })
      expect(output.mock.lastCall?.[0]).toContain('settings.runtime.effort=medium')
      expect(output.mock.lastCall?.[0]).toContain('settings.configured.ultracode=true')
      expect(output.mock.lastCall?.[0]).toContain('settings.runtime.ultracode=false')
      await show({ client, flags, cwd: '.', json: true })
      const printed = JSON.parse(output.mock.lastCall?.[0])
      if (full) {
        expect(printed.result.worker.startOptions).toEqual(startOptions)
      } else {
        expect(printed.result.settings).toEqual({ configured, runtime })
      }
    }
  } finally {
    output.mockRestore()
  }
})

it('quotes unsafe check keys at every level without quoting server fields', () => {
  const text = formatMessageViewText({
    id: 'm',
    from: 'worker',
    type: 'worker_done',
    payload: {
      'phase=done workerSettings.runtime.effort': 'high',
      a: { 'b workerSettings.runtime.effort': 'high' },
      'parent\nkey': { effort: 'high' },
      workerSettings: { runtime: { effort: 'medium' } }
    }
  })
  expect(text).toContain('"phase=done workerSettings.runtime.effort"=high')
  expect(text).toContain('a."b workerSettings.runtime.effort"=high')
  expect(text).toContain('"parent\\nkey".effort=high')
  expect(text).toContain('workerSettings.runtime.effort=medium')
})
