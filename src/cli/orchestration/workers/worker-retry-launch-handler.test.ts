import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_REQUIRED_COMMITS_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { relayedWslRouteFor } from '../../runtime/connection/relayed-wsl-route-id'
import { RemoteRuntimeCompatGate } from '../../runtime/connection/remote-runtime-compat-gate'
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

  it('refuses a guarded start on a relayed WSL route before sending across separate sockets', async () => {
    const selector = 'relayed-wsl:windows:wsl%3AUbuntu'
    const gate = new RemoteRuntimeCompatGate('/tmp/orca-unused', null, relayedWslRouteFor(selector))
    const sent: string[] = []
    const client = new RuntimeClient('/tmp/orca-unused', 1000, null, selector)
    const status = {
      capabilities: [
        ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
        ORCHESTRATION_WORKER_REQUIRED_COMMITS_RUNTIME_CAPABILITY
      ]
    }
    const unexpectedSend = (m: string): Promise<never> => {
      sent.push(m)
      return Promise.reject(new Error(`Unexpected relay send: ${m}`))
    }
    vi.spyOn(client, 'call').mockImplementation(async (method, params, options) => {
      if (method !== 'orchestration.workerStart') {
        return { id: 'aux', ok: true, result: status, _meta: { runtimeId: 'wsl' } }
      }
      const response = await gate.send({
        method,
        params,
        timeoutMs: 1000,
        requestSelection: options?.requestSelection,
        connection: {
          endpoint: 'ws://relay.invalid',
          credential: { kind: 'token', deviceToken: 'c' },
          hostPublicKeyB64: 'k'
        },
        transport: {
          sendWebSocketRequest: (_conn, m) => unexpectedSend(m),
          sendWebSocketRequestWithStatusPreflight: (_conn, m) => unexpectedSend(m)
        }
      })
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      return response
    })
    await expect(
      ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['task', 'task_1'],
          ['agent', 'claude'],
          ['from', 'term_coord'],
          ['require-commit', 'a'.repeat(40)]
        ]),
        client,
        cwd: process.cwd(),
        json: true
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      data: { requestSent: false }
    })
    expect(sent).toEqual([])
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

  it('rejects a blank --retry-of instead of silently starting a new task', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI worker-start handler calls only client.call.
    const client = {
      call: async (method: string, _params?: Record<string, unknown>) => {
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
    await expect(
      ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['retry-of', ''],
          ['spec', 'check'],
          ['agent', 'claude'],
          ['from', 'term_coord'],
          ['full', true]
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
    ).rejects.toThrow('Missing value for --retry-of')
  })
})
