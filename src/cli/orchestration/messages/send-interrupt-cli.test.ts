import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY,
  ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { dispatch as dispatchCliCommand } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'
import type { RuntimeCallOptions } from '../../runtime/connection/types'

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

  it('reuses the contract status probe and binds --interrupt to socket-level status preflight', async () => {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const calls: { method: string; params: unknown; options?: RuntimeCallOptions }[] = []
    vi.spyOn(client, 'call').mockImplementation(
      async (method: string, params?: unknown, options?: RuntimeCallOptions) => {
        calls.push({ method, params, options })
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
      }
    )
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
    await client.ensureOrchestrationContractCompatible()
    expect(calls.map((entry) => entry.method)).toEqual(['status.get', 'orchestration.send'])
    expect(calls[1]?.params).toMatchObject({ interrupt: true })
    expect(calls[1]?.options?.preflightRuntimeId).toBe('rt_new')
    const selector = calls[1]?.options?.requestSelection?.paramsForStatus
    expect(selector).toBeTypeOf('function')
    expect(() => selector?.({ capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] })).toThrow(
      "This Orca doesn't support orchestration send --interrupt yet."
    )
  })

  it('refuses --delivery immediate on an older runtime without sending mail and forwards it when supported', async () => {
    const oldClient = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const oldSpy = vi.spyOn(oldClient, 'call').mockImplementation(async (method: string) => {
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
          ['body', 'Do not push'],
          ['delivery', 'immediate']
        ]),
        client: oldClient,
        cwd: '/tmp',
        json: true
      })
    ).rejects.toMatchObject({
      code: 'unsupported_capability',
      message: "This Orca doesn't support orchestration send --delivery immediate yet."
    })
    expect(oldSpy).toHaveBeenCalledTimes(1)

    const newClient = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const calls: { method: string; params: unknown; options?: RuntimeCallOptions }[] = []
    vi.spyOn(newClient, 'call').mockImplementation(
      async (method: string, params?: unknown, options?: RuntimeCallOptions) => {
        calls.push({ method, params, options })
        if (method === 'status.get') {
          return {
            id: 'req_status',
            ok: true,
            result: {
              capabilities: [
                ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
                ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY
              ]
            },
            _meta: { runtimeId: 'rt_new' }
          }
        }
        return {
          id: 'req_send',
          ok: true,
          result: { message: { id: 'msg_1' } },
          _meta: { runtimeId: 'rt_new' }
        }
      }
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await dispatchCliCommand(['orchestration', 'send'], {
      flags: new Map<string, string | boolean>([
        ['from', 'term_coord'],
        ['to', 'dispatch:ctx_1'],
        ['subject', 'Stop'],
        ['body', 'Do not push'],
        ['delivery', 'immediate']
      ]),
      client: newClient,
      cwd: '/tmp',
      json: true
    })
    expect(calls.map((entry) => entry.method)).toEqual(['status.get', 'orchestration.send'])
    expect(calls[1]?.params).toMatchObject({ delivery: 'immediate' })
  })
})
