import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_REQUIRED_COMMITS_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'

describe('CLI orchestration worker-start --retry-of params', () => {
  afterEach(() => vi.restoreAllMocks())

  it('refuses a retry when the recipient lost commit verification after the capability probe', async () => {
    const client = new RuntimeClient('/tmp/orca-unused', 1000, null, null)
    const contract = ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY
    const capable = {
      capabilities: [
        contract,
        ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY,
        ORCHESTRATION_WORKER_REQUIRED_COMMITS_RUNTIME_CAPABILITY
      ]
    }
    const older = { capabilities: [contract] }
    vi.spyOn(client, 'call').mockImplementation(async (method, _params, options) => {
      if (method === 'status.get') {
        return { id: 'probe', ok: true, result: capable, _meta: { runtimeId: 'before' } }
      }
      if (method === 'orchestration.workerStart') {
        options?.requestSelection?.paramsForStatus(older)
        throw new Error('A worker start reached an incompatible runtime')
      }
      throw new Error(`Unexpected method: ${method}`)
    })
    await expect(
      ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['task', 'task_1'],
          ['retry-of', 'ctx_prev'],
          ['agent', 'claude'],
          ['from', 'term_coord'],
          ['model', 'sonnet'],
          ['require-commit', 'a'.repeat(40)]
        ]),
        client,
        cwd: process.cwd(),
        json: true
      })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      data: { requestSent: false, effectsApplied: false }
    })
  })

  it('leaves worktree undefined when omitted on --retry-of and forwards it when explicit', async () => {
    const calls: { method: string; params: Record<string, unknown> | undefined }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI worker-start handler calls only client.call.
    const client = {
      call: async (method: string, params?: Record<string, unknown>) => {
        calls.push({ method, params })
        if (method === 'status.get') {
          return {
            result: { capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] },
            meta: { runtimeId: 'rt_cli' }
          }
        }
        return {
          result: { dispatchId: 'ctx_new', taskId: 'task_1', state: 'ready' },
          meta: { runtimeId: 'rt_cli' }
        }
      }
    } as unknown as RuntimeClient
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['task', 'task_1'],
          ['retry-of', 'ctx_prev'],
          ['agent', 'claude'],
          ['from', 'term_coord'],
          ['full', true]
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
      const omittedCall = calls.findLast((call) => call.method === 'orchestration.workerStart')
      expect(omittedCall?.params).toMatchObject({
        task: 'task_1',
        retryOf: 'ctx_prev',
        agent: 'claude',
        worktree: undefined
      })

      await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['task', 'task_1'],
          ['retry-of', 'ctx_prev'],
          ['worktree', 'id:repo::other'],
          ['agent', 'claude'],
          ['from', 'term_coord'],
          ['full', true]
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
      const explicitCall = calls.findLast((call) => call.method === 'orchestration.workerStart')
      expect(explicitCall?.params).toMatchObject({
        task: 'task_1',
        retryOf: 'ctx_prev',
        worktree: 'id:repo::other'
      })
    } finally {
      output.mockRestore()
    }
  })
})
