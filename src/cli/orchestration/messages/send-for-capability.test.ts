import { describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_SEND_HANDLER } from './message-send-handler'
import { ORCHESTRATION_SEND_FOR_QUESTION_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { HandlerContext } from '../../dispatch/dispatch'

function makeContext(call: ReturnType<typeof vi.fn>): HandlerContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send handler only calls client.call, which the scripted runtime implements.
  const client = { call } as unknown as HandlerContext['client']
  return {
    flags: new Map<string, string | boolean>([
      ['to', 'dispatch:ctx_1'],
      ['from', 'term_coord'],
      ['subject', 'Relay'],
      ['body', 'Answer'],
      ['for', 'msg_q1']
    ]),
    rawArgs: ['orchestration', 'send'],
    client,
    cwd: process.cwd(),
    json: true
  }
}

describe('orchestration send --for runtime capability check', () => {
  it('refuses --for before sending when the target runtime does not advertise support', async () => {
    const call = vi.fn(async (method: string) => {
      if (method === 'status.get') {
        return { result: { capabilities: [] } }
      }
      throw new Error(`Unexpected RPC call: ${method}`)
    })
    await expect(
      ORCHESTRATION_SEND_HANDLER['orchestration send'](makeContext(call))
    ).rejects.toThrow(/too old to link a follow-up with --for.*Nothing was sent\./)
    expect(call).toHaveBeenCalledWith('status.get')
    expect(call).not.toHaveBeenCalledWith('orchestration.send', expect.anything())
  })

  it('forwards forQuestion when the runtime advertises the capability', async () => {
    const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'status.get') {
        return { result: { capabilities: [ORCHESTRATION_SEND_FOR_QUESTION_RUNTIME_CAPABILITY] } }
      }
      if (method === 'orchestration.send') {
        return {
          result: {
            delivery: 'reopened',
            followUpOf: 'ctx_1',
            dispatchId: 'ctx_2',
            taskId: 'task_2',
            state: 'ready',
            forQuestion: { question: params?.forQuestion, linked: true }
          }
        }
      }
      throw new Error(`Unexpected RPC call: ${method}`)
    })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await ORCHESTRATION_SEND_HANDLER['orchestration send'](makeContext(call))
      expect(call).toHaveBeenCalledWith(
        'orchestration.send',
        expect.objectContaining({ forQuestion: 'msg_q1' })
      )
    } finally {
      logSpy.mockRestore()
    }
  })
})
