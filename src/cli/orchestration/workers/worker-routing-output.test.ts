import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatWorkerLaunchRouting,
  workerRouting,
  workerSettings
} from '#shared/orchestration/workers/worker-settings'
import { formatAgentFieldsText } from '../agent-view'
import { ORCHESTRATION_DISPATCH_INSPECTION_HANDLERS } from '../dispatches/dispatch-handlers'
import { WORKER_SHOW_VIEW } from './worker-agent-views'
import { ORCHESTRATION_WORKER_OBSERVATION_HANDLERS } from './worker-observation-handlers'
import { formatWorkerStart } from './worker-output'
import { WORKER_START_VIEW } from './worker-start-agent-view'
import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import type { WorkerShowResult } from '#shared/orchestration/workers/orchestration-worker-view-results'
import type { RuntimeClient } from '../../runtime/client'

function stubClient(reply: unknown): RuntimeClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only implements client.call read by the command handler.
  return { call: vi.fn().mockResolvedValue(reply) } as unknown as RuntimeClient
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('workerRouting and formatWorkerLaunchRouting', () => {
  it('returns undefined when no routing metadata exists and agent was not changed', () => {
    const launch = {
      requested: { agent: 'claude', model: 'sonnet', effort: null },
      effective: { agent: 'claude', model: 'sonnet', effort: null }
    }
    expect(workerRouting({ launch })).toBeUndefined()
    expect(formatWorkerLaunchRouting(launch)).toBeUndefined()
  })

  it('formats rewritten agent with and without reason and strips ANSI sequences', () => {
    expect(
      formatWorkerLaunchRouting({
        requested: { agent: 'claude', model: null, effort: null },
        effective: { agent: 'codex', model: null, effort: null },
        routing: { rewritten: true, reason: '\u001b[31mClaude quota at 95%\u001b[0m' }
      })
    ).toBe('Routing: claude -> codex (Claude quota at 95%)')

    expect(
      formatWorkerLaunchRouting({
        requested: { agent: 'claude', model: null, effort: null },
        effective: { agent: 'codex', model: null, effort: null },
        routing: { rewritten: true }
      })
    ).toBe('Routing: claude -> codex')
  })

  it('formats hook-selected agent when caller omitted --agent', () => {
    const launch = {
      requested: { agent: null, model: null, effort: null },
      effective: { agent: 'codex', model: null, effort: null },
      routing: { rewritten: true, reason: 'Default policy' }
    }
    expect(workerRouting({ launch })).toEqual({
      effectiveAgent: 'codex',
      rewritten: true,
      reason: 'Default policy'
    })
    expect(formatWorkerLaunchRouting(launch)).toBe('Routing: codex (Default policy)')
  })

  it('formats same-agent preference rewrites and pass-through reasons', () => {
    expect(
      formatWorkerLaunchRouting({
        requested: { agent: 'claude', model: 'sonnet', effort: null },
        effective: { agent: 'claude', model: 'opus', effort: 'max' },
        routing: { rewritten: true, reason: 'Complex refactor' }
      })
    ).toBe('Routing: claude (launch preferences rewritten; Complex refactor)')

    expect(
      formatWorkerLaunchRouting({
        requested: { agent: 'claude', model: null, effort: null },
        effective: { agent: 'claude', model: null, effort: null },
        routing: { rewritten: false, reason: 'Quota healthy' }
      })
    ).toBe('Routing: Quota healthy')
  })

  it('keeps workerSettings model/effort isolation intact when agent was rewritten', () => {
    const startOptions = {
      launch: {
        requested: { agent: 'claude', model: 'opus', effort: 'max' },
        effective: { agent: 'codex', model: 'gpt-5.4', effort: 'high' },
        routing: { rewritten: true, reason: 'Fallback to codex' }
      }
    }
    expect(workerSettings(startOptions)).toEqual({
      requested: { model: 'opus', effort: 'max' },
      configured: { model: 'gpt-5.4', effort: 'high' },
      runtime: undefined
    })
  })
})

describe('worker-start, worker-show and dispatch-show routing surfacing', () => {
  it('surfaces requestedAgent and routingReason in WORKER_START_VIEW and formatWorkerStart', () => {
    const receipt: WorkerStartReceipt = {
      runId: 'run_1',
      taskId: 'task_1',
      dispatchId: 'ctx_1',
      state: 'ready',
      launch: {
        requested: { agent: 'claude', model: 'opus', effort: null },
        effective: { agent: 'codex', model: 'gpt-5.4', effort: 'high' },
        routing: { rewritten: true, reason: 'Claude quota low' }
      }
    }
    const fields = WORKER_START_VIEW.fields(receipt)
    expect(fields.agent).toBe('codex')
    expect(fields.requestedAgent).toBe('claude')
    expect(fields.model).toBe('gpt-5.4')
    expect(fields.effort).toBe('high')
    expect(fields.routingReason).toBe('Claude quota low')
    expect(formatAgentFieldsText(fields)).toContain('requestedAgent=claude')
    expect(formatAgentFieldsText(fields)).toContain('routingReason="Claude quota low"')
    expect(formatWorkerStart(receipt)).toContain('Routing: claude -> codex (Claude quota low)')

    const plainReceipt: WorkerStartReceipt = {
      runId: 'run_1',
      taskId: 'task_2',
      dispatchId: 'ctx_2',
      state: 'ready',
      launch: {
        requested: { agent: 'claude', model: null, effort: null },
        effective: { agent: 'claude', model: null, effort: null }
      }
    }
    const plainFields = WORKER_START_VIEW.fields(plainReceipt)
    expect(plainFields.requestedAgent).toBeUndefined()
    expect(plainFields.routingReason).toBeUndefined()
    expect(formatWorkerStart(plainReceipt)).not.toContain('Routing:')
  })

  it('surfaces routing in WORKER_SHOW_VIEW and worker-show --full output', async () => {
    const showResult: WorkerShowResult = {
      dispatch: { id: 'ctx_1', taskId: 'task_1', runId: 'run_1', status: 'dispatched' },
      worker: {
        dispatchId: 'ctx_1',
        state: 'ready',
        stage: 'ready',
        startOptions: {
          launch: {
            requested: { agent: 'claude', model: null, effort: null },
            effective: { agent: 'codex', model: 'gpt-5.4', effort: 'high' },
            routing: { rewritten: true, reason: 'Claude rate limited' }
          }
        }
      },
      observation: { agentWait: null }
    }
    const fields = WORKER_SHOW_VIEW.fields(showResult)
    expect(fields.agent).toBe('codex')
    expect(fields.requestedAgent).toBe('claude')
    expect(fields.routingReason).toBe('Claude rate limited')

    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args) => logged.push(args.join(' ')))
    await ORCHESTRATION_WORKER_OBSERVATION_HANDLERS['orchestration worker-show']({
      flags: new Map<string, string | boolean>([
        ['dispatch', 'ctx_1'],
        ['full', true]
      ]),
      json: false,
      cwd: process.cwd(),
      client: stubClient({ ok: true, result: showResult })
    })
    expect(logged.join('\n')).toContain('Routing: claude -> codex (Claude rate limited)')
  })

  it('surfaces routing in dispatch-show text and json output', async () => {
    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args) => logged.push(args.join(' ')))
    const rpcReply = {
      ok: true,
      result: {
        dispatch: { id: 'ctx_1', task_id: 'task_1', status: 'dispatched' },
        launch: {
          requested: { agent: 'claude', model: null, effort: null },
          effective: { agent: 'codex', model: null, effort: null },
          routing: { rewritten: true, reason: 'Claude quota low' }
        }
      }
    }
    await ORCHESTRATION_DISPATCH_INSPECTION_HANDLERS['orchestration dispatch-show']({
      flags: new Map<string, string | boolean>([['task', 'task_1']]),
      json: false,
      cwd: process.cwd(),
      client: stubClient(rpcReply)
    })
    expect(logged[0]).toBe(
      'ctx_1 task=task_1 [dispatched]\nRouting: claude -> codex (Claude quota low)'
    )

    await ORCHESTRATION_DISPATCH_INSPECTION_HANDLERS['orchestration dispatch-show']({
      flags: new Map<string, string | boolean>([['task', 'task_1']]),
      json: true,
      cwd: process.cwd(),
      client: stubClient(rpcReply)
    })
    expect(JSON.parse(logged[1])).toEqual({ ok: true, result: rpcReply.result })
  })

  it('does not leak cleared pre-hook model/effort in WORKER_START_VIEW and sanitizes pending requested agent', () => {
    const clearedReceipt: WorkerStartReceipt = {
      runId: 'run_1',
      taskId: 'task_3',
      dispatchId: 'ctx_3',
      state: 'ready',
      launch: {
        requested: { agent: 'claude', model: 'opus', effort: 'max' },
        effective: { agent: 'codex', model: null, effort: null },
        routing: { rewritten: true, agentRewritten: true, reason: 'Claude quota low' }
      }
    }
    const clearedFields = WORKER_START_VIEW.fields(clearedReceipt)
    expect(clearedFields.agent).toBe('codex')
    expect(clearedFields.requestedAgent).toBe('claude')
    expect(clearedFields.model).toBeUndefined()
    expect(clearedFields.effort).toBeUndefined()

    const pendingReceipt: WorkerStartReceipt = {
      runId: 'run_1',
      taskId: 'task_4',
      dispatchId: 'ctx_4',
      state: 'starting',
      launch: {
        requested: { agent: '\u001b[31mclaude\u001b[0m', model: 'opus', effort: 'high' },
        effective: null
      }
    }
    const pendingFields = WORKER_START_VIEW.fields(pendingReceipt)
    expect(pendingFields.agent).toBe('claude')
    expect(pendingFields.model).toBe('opus')
    expect(pendingFields.effort).toBe('high')
  })

  it('does not misreport a configured alias preference-only rewrite as an agent switch', () => {
    const aliasPrefLaunch = {
      requested: { agent: 'my-claude', model: null, effort: null },
      effective: { agent: 'claude', model: 'opus', effort: null },
      routing: { rewritten: true, agentRewritten: false, reason: 'Complex task' }
    }
    expect(workerRouting({ launch: aliasPrefLaunch })).toEqual({
      effectiveAgent: 'claude',
      rewritten: true,
      reason: 'Complex task'
    })
    expect(formatWorkerLaunchRouting(aliasPrefLaunch)).toBe(
      'Routing: claude (launch preferences rewritten; Complex task)'
    )
  })
})
