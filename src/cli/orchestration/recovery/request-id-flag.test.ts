import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError } from '../../runtime/connection/types'
import { callOrchestrationMutation } from './mutation-request'

describe('pre-registered --request-id flag', () => {
  it('forwards caller-supplied --request-id on the very first call', async () => {
    const requestId = '44444444-4444-4444-8444-444444444444'
    const call = vi.fn().mockResolvedValue({ ok: true })
    const client = { call } as unknown as RuntimeClient
    const flags = new Map<string, string | boolean>([['request-id', requestId]])

    await callOrchestrationMutation(client, flags, 'orchestration.workerStart', { spec: 'test' })

    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0]?.[2]).toMatchObject({ orchestrationRequestId: requestId })
  })

  it('rejects a non-UUID --request-id before invoking the runtime', async () => {
    const call = vi.fn()
    const client = { call } as unknown as RuntimeClient
    const flags = new Map<string, string | boolean>([['request-id', 'not-a-uuid']])

    await expect(
      callOrchestrationMutation(client, flags, 'orchestration.send', { subject: 'hi' })
    ).rejects.toMatchObject({
      code: 'invalid_argument'
    } satisfies Partial<RuntimeClientError>)
    expect(call).not.toHaveBeenCalled()
  })

  it('rejects passing both --request-id and --retry-request together', async () => {
    const uuidA = '55555555-5555-4555-8555-555555555555'
    const uuidB = '66666666-6666-4666-8666-666666666666'
    const call = vi.fn()
    const client = { call } as unknown as RuntimeClient
    const flags = new Map<string, string | boolean>([
      ['request-id', uuidA],
      ['retry-request', uuidB]
    ])

    await expect(
      callOrchestrationMutation(client, flags, 'orchestration.reply', { id: 'msg_1', body: 'ok' })
    ).rejects.toMatchObject({
      code: 'invalid_argument'
    } satisfies Partial<RuntimeClientError>)
    expect(call).not.toHaveBeenCalled()
  })
})
