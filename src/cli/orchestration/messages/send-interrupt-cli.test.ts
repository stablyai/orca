import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REPORT_PURPOSE_CAPABILITY,
  ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY,
  ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { dispatch as dispatchCliCommand } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'
import type { RuntimeCallOptions } from '../../runtime/connection/types'

describe('orchestration message delivery capabilities', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['send', 'report'],
    ['reply', 'act']
  ] as const)(
    'pins plain %s --purpose %s and refuses an older recipient',
    async (command, purpose) => {
      const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
      const status = {
        capabilities: [
          ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
          ORCHESTRATION_REPORT_PURPOSE_CAPABILITY
        ]
      }
      const flags = new Map<string, string | boolean>([
        ['from', 'term_coord'],
        ['body', 'update'],
        ['purpose', purpose]
      ])
      if (command === 'send') {
        flags.set('to', 'run:run_1')
        flags.set('subject', 'progress')
      } else {
        flags.set('id', 'msg_1')
      }
      vi.spyOn(client, 'call').mockImplementation(async (method, _params, options) => {
        if (method === 'status.get') {
          return { id: 'req_status', ok: true, result: status, _meta: { runtimeId: 'rt_new' } }
        }
        expect(method).toBe(`orchestration.${command}`)
        expect(options?.preflightRuntimeId).toBe('rt_new')
        const select = options?.requestSelection?.paramsForStatus
        expect(select?.(status)).toMatchObject({ purpose })
        select?.({ capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] })
        throw new Error('The replacement runtime would have received the message')
      })
      await expect(
        dispatchCliCommand(['orchestration', command], {
          flags,
          client,
          cwd: '/tmp',
          json: true
        })
      ).rejects.toMatchObject({ code: 'unsupported_capability' })
    }
  )

  it('sends plain mail on a runtime advertising the older chat-only interrupt capability', async () => {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const status = {
      capabilities: [
        ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
        ORCHESTRATION_SEND_INTERRUPT_RUNTIME_CAPABILITY
      ]
    }
    vi.spyOn(client, 'call').mockImplementation(async (method, params, options) => {
      if (method === 'status.get') {
        return { id: 'req_status', ok: true, result: status, _meta: { runtimeId: 'rt_old' } }
      }
      expect(method).toBe('orchestration.send')
      const selected = options?.requestSelection?.paramsForStatus(status) ?? params
      expect(selected).toMatchObject({
        to: 'dispatch:ctx_1',
        subject: 'Stop',
        body: 'Switch plans'
      })
      expect(selected).not.toHaveProperty('interrupt')
      return {
        id: 'req_send',
        ok: true,
        result: { message: { id: 'msg_1' } },
        _meta: { runtimeId: 'rt_old' }
      }
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await dispatchCliCommand(['orchestration', 'send'], {
      flags: new Map<string, string | boolean>([
        ['from', 'term_coord'],
        ['to', 'dispatch:ctx_1'],
        ['subject', 'Stop'],
        ['body', 'Switch plans'],
        ['interrupt', true]
      ]),
      client,
      cwd: '/tmp',
      json: false
    })
    expect(log.mock.calls).toEqual([
      ['messageId=msg_1\ninterrupt: not available for this agent (delivered as normal mail)']
    ])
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
                ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY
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
    expect(
      selector?.({ capabilities: [ORCHESTRATION_BEST_EFFORT_SEND_INTERRUPT_RUNTIME_CAPABILITY] })
    ).toMatchObject({ interrupt: true })
    expect(
      selector?.({ capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] })
    ).not.toHaveProperty('interrupt')
  })

  it('refuses --delivery immediate on an older runtime without sending mail and forwards it when supported', async () => {
    const run = (capabilities: string[]) => {
      const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
      const calls: { method: string; params: unknown }[] = []
      vi.spyOn(client, 'call').mockImplementation(async (method: string, params?: unknown) => {
        calls.push({ method, params })
        const result = method === 'status.get' ? { capabilities } : { message: { id: 'msg_1' } }
        return { id: `req_${method}`, ok: true, result, _meta: { runtimeId: 'rt_1' } }
      })
      const flags = new Map<string, string | boolean>([
        ['from', 'term_coord'],
        ['to', 'dispatch:ctx_1'],
        ['subject', 'Stop'],
        ['body', 'Do not push'],
        ['delivery', 'immediate']
      ])
      return {
        calls,
        promise: dispatchCliCommand(['orchestration', 'send'], {
          flags,
          client,
          cwd: '/tmp',
          json: true
        })
      }
    }
    const oldRun = run([ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY])
    await expect(oldRun.promise).rejects.toMatchObject({
      code: 'unsupported_capability',
      message: "This Orca doesn't support orchestration send --delivery immediate yet."
    })
    expect(oldRun.calls.map((c) => c.method)).toEqual(['status.get'])
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const newRun = run([
      ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
      ORCHESTRATION_SEND_DELIVERY_MODE_RUNTIME_CAPABILITY
    ])
    await newRun.promise
    expect(newRun.calls.map((c) => c.method)).toEqual(['status.get', 'orchestration.send'])
    expect(newRun.calls[1]?.params).toMatchObject({ delivery: 'immediate' })
  })
})
