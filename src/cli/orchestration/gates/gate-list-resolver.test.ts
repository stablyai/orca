import { afterEach, expect, it, vi } from 'vitest'
import { findCommandSpec } from '../../arguments/args'
import { dispatch } from '../../dispatch/dispatch'
import { formatCommandHelp } from '../../discovery/help'
import { COMMAND_SPECS } from '../../specs'
import { RuntimeClient } from '../../runtime/client'

afterEach(() => {
  vi.restoreAllMocks()
})

it('prints the resolver in brief JSON and the row fields in full JSON', async () => {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req_gates',
    ok: true,
    result: {
      count: 2,
      runId: 'run_1',
      gates: [
        {
          id: 'gate_1',
          task_id: 'task_1',
          status: 'resolved',
          question: 'Ship it?',
          options: '[]',
          resolution: 'yes',
          resolved_at: '2026-12-11 09:00:00',
          resolved_by: {
            kind: 'terminal',
            handle: 'term_coord',
            dispatch_id: null,
            run_id: 'run_1'
          }
        },
        {
          id: 'gate_old',
          task_id: 'task_1',
          status: 'resolved',
          question: 'Older?',
          options: '[]',
          resolution: 'no',
          resolved_at: '2026-12-01 09:00:00',
          resolved_by: null
        }
      ]
    },
    _meta: { runtimeId: 'rt_test' }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const flags = new Map<string, string | boolean>([['run', 'run_1']])
  const context = { flags, client, cwd: '/tmp', json: true }

  await dispatch(['orchestration', 'gate-list'], context)
  flags.set('full', true)
  await dispatch(['orchestration', 'gate-list'], context)

  const [brief, full] = log.mock.calls.map(([output]) => JSON.parse(String(output)))
  expect(brief.result.gates).toEqual([
    {
      id: 'gate_1',
      taskId: 'task_1',
      status: 'resolved',
      question: 'Ship it?',
      resolvedBy: { kind: 'terminal', handle: 'term_coord', runId: 'run_1' },
      resolvedAt: '2026-12-11 09:00:00'
    },
    {
      id: 'gate_old',
      taskId: 'task_1',
      status: 'resolved',
      question: 'Older?',
      resolvedAt: '2026-12-01 09:00:00'
    }
  ])
  expect(full.result.gates[0].resolved_by).toEqual({
    kind: 'terminal',
    handle: 'term_coord',
    dispatch_id: null,
    run_id: 'run_1'
  })
  expect(full.result.gates[1].resolved_by).toBeNull()
})

it('documents who may resolve a gate on gate-resolve --help', () => {
  const spec = findCommandSpec(COMMAND_SPECS, ['orchestration', 'gate-resolve'])
  expect(spec).toBeDefined()
  const help = formatCommandHelp(spec!)
  expect(help).toContain('run_required')
  expect(help).toContain('run-use')
  expect(help).toContain('recorded as the board')
})
