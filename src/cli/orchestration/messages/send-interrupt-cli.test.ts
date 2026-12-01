import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { dispatch as dispatchCliCommand } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'

describe('orchestration send --interrupt CLI handling', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('refuses --interrupt clearly on an older runtime without sending mail', async () => {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const callSpy = vi.spyOn(client, 'call').mockImplementation(async (method: string) => {
      if (method === 'status.get') {
        return {
          id: 'req_status',
          ok: true,
          result: { capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] },
          _meta: { runtimeId: 'rt_old' }
        }
      }
      throw new Error(`unexpected ${method}`)
    })

    await expect(
      dispatchCliCommand(['orchestration', 'send'], {
        flags: new Map<string, string | boolean>([
          ['from', 'term_coord'],
          ['to', 'dispatch:ctx_1'],
          ['subject', 'Stop'],
          ['body', 'Switch plans'],
          ['interrupt', true]
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
    ).rejects.toMatchObject({
      code: 'unsupported_capability',
      message: "This Orca doesn't support orchestration send --interrupt yet."
    })
    expect(callSpy).toHaveBeenCalledTimes(1)
    expect(callSpy).toHaveBeenCalledWith('status.get', undefined, { timeoutMs: 15_000 })
  })

  it('reuses the contract status probe so supported --interrupt makes only one status.get call', async () => {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const calls: { method: string; params: unknown }[] = []
    vi.spyOn(client, 'call').mockImplementation(async (method: string, params?: unknown) => {
      calls.push({ method, params })
      if (method === 'status.get') {
        return {
          id: 'req_status',
          ok: true,
          result: {
            capabilities: [
              ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
              ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY
            ]
          },
          _meta: { runtimeId: 'rt_new' }
        }
      }
      if (method === 'orchestration.send') {
        return {
          id: 'req_send',
          ok: true,
          result: { message: { id: 'msg_1' } },
          _meta: { runtimeId: 'rt_new' }
        }
      }
      throw new Error(`unexpected ${method}`)
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await dispatchCliCommand(['orchestration', 'send'], {
      flags: new Map<string, string | boolean>([
        ['from', 'term_coord'],
        ['to', 'dispatch:ctx_1'],
        ['subject', 'Pivot'],
        ['body', 'New instructions'],
        ['interrupt', true]
      ]),
      client,
      cwd: '/tmp',
      json: true
    })
    // Reusing ensureOrchestrationContractCompatible means a second call also adds zero status.get calls.
    await client.ensureOrchestrationContractCompatible()
    expect(calls.map((entry) => entry.method)).toEqual(['status.get', 'orchestration.send'])
    expect(calls[1]?.params).toMatchObject({ interrupt: true })
  })
})
