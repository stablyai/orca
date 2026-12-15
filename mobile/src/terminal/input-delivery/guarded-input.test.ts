import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { expect, it } from 'vitest'
import * as z from 'zod'
import { cancelledInput } from './mobile-terminal-input-owner'
import { MobileTerminalInputSender } from './mobile-terminal-input-sender'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { terminalInputSend } from '../host-operations/mobile-terminal-operations'

it.each(['waiting', 'before write'])(
  'cancelling a guarded input (%s) leaves the next ordinary key at sequence one',
  async (stage) => {
    const writes: unknown[] = []
    let current = stage !== 'waiting'
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (method, params, options) => {
        if (method === 'terminal.openInputSession') {
          return { id: 'open', ok: true, result: { inputSessionId: 's' } }
        }
        current = false
        await Promise.resolve()
        options?.beforeSend?.()
        writes.push(params)
        return { id: 'send', ok: true, result: { send: { accepted: true } } }
      }
    }
    const sender = new MobileTerminalInputSender()
    const params = { terminal: 'A', enter: false, client: { type: 'mobile' as const, id: 'phone' } }
    const guarded = sender.request(client, { ...params, text: 'secret' }, undefined, true, {
      cancelIfStale: () => !current
    })
    const ordinary = sender.request(client, { ...params, text: 'k' }, undefined, true)
    expect(await guarded).toBe(cancelledInput)
    expect(terminalInputSend.interpret(await ordinary)).toBe(true)
    expect(writes).toEqual([
      expect.objectContaining({ text: 'k', inputSequence: { sessionId: 's', seq: 1 } })
    ])
  }
)

it.each([true, false])(
  'orders keys around a native write without consuming a sequence (accepted: %s)',
  async (accepted) => {
    const writes: unknown[] = []
    const started = Promise.withResolvers<void>()
    const first = Promise.withResolvers<void>()
    const native = Promise.withResolvers<void>()
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (method, params, options) => {
        if (method === 'terminal.openInputSession') {
          return { id: 'open', ok: true, result: { inputSessionId: 's' } }
        }
        options?.beforeSend?.()
        writes.push(params)
        if (writes.length === 1) {
          started.resolve()
          await first.promise
        }
        return { id: 'send', ok: true, result: { send: { accepted: true } } }
      }
    }
    const sender = new MobileTerminalInputSender()
    const params = { terminal: 'A', client: { type: 'mobile' as const, id: 'phone' } }
    const key = (text: string) => sender.request(client, { ...params, text }, undefined, true)
    const earlier = key('a')
    await started.promise
    const secret = sender.request(client, params, undefined, true, {
      nativeWrite: async () => {
        writes.push('native')
        await native.promise
        return accepted
      }
    })
    const later = key('b')
    expect(writes).toHaveLength(1)
    first.resolve()
    await earlier
    expect(writes).toEqual([
      { ...params, text: 'a', inputSequence: { sessionId: 's', seq: 1 } },
      'native'
    ])
    native.resolve()
    const outcome = await secret
    if (accepted) {
      expect(terminalInputSend.interpret(outcome)).toBe(true)
    } else {
      expect(outcome).toBe(cancelledInput)
    }
    expect(terminalInputSend.interpret(await later)).toBe(true)
    expect(writes[2]).toEqual({ ...params, text: 'b', inputSequence: { sessionId: 's', seq: 2 } })
  }
)

const orderedKey = z.object({
  text: z.string(),
  inputSequence: z.object({ sessionId: z.literal('s'), seq: z.number() })
})

type Input = 'key' | 'secret' | 'cancel'

function* inputPlans(length: number): Generator<Input[]> {
  if (!length) {
    yield []
    return
  }
  for (const prefix of inputPlans(length - 1)) {
    for (const input of ['key', 'secret', 'cancel'] as const) {
      yield [...prefix, input]
    }
  }
}

it.each([1, 2, 3, 4, 5])(
  'matches serial delivery for every input plan of length %i',
  async (length) => {
    for (const plan of inputPlans(length)) {
      const sender = new MobileTerminalInputSender()
      const params = { terminal: 'A', client: { type: 'mobile' as const, id: 'phone' } }
      const writes: string[] = []
      const sequences: number[] = []
      let activeKeys = 0
      let activeSecrets = 0
      const client: RpcClient = {
        ...createFakeRpcClient(),
        sendRequest: async (method, args) => {
          if (method === 'terminal.openInputSession') {
            return { id: 'open', ok: true, result: { inputSessionId: 's' } }
          }
          const { text, inputSequence } = orderedKey.parse(args)
          if (activeSecrets) {
            writes.push('overlap')
          }
          activeKeys++
          sequences.push(inputSequence.seq)
          writes.push(...text)
          await Promise.resolve()
          activeKeys--
          return { id: 'send', ok: true, result: { send: { accepted: true } } }
        }
      }
      const replies = await Promise.all(
        plan.map((input, index) => {
          if (input === 'key') {
            return sender.request(client, { ...params, text: String(index) }, undefined, true)
          }
          return sender.request(client, params, undefined, true, {
            nativeWrite: async () => {
              if (activeSecrets || activeKeys) {
                writes.push('overlap')
              }
              activeSecrets++
              writes.push(input + index)
              await Promise.resolve()
              activeSecrets--
              return input === 'secret'
            }
          })
        })
      )
      const trace = plan.join(' ')
      expect(writes, trace).toEqual(
        plan.map((input, index) => (input === 'key' ? String(index) : input + index))
      )
      expect(sequences, trace).toEqual(sequences.map((_, index) => index + 1))
      expect(
        replies.map((reply) =>
          reply === cancelledInput ? 'cancel' : terminalInputSend.interpret(reply)
        ),
        trace
      ).toEqual(plan.map((input) => (input === 'cancel' ? 'cancel' : true)))
    }
  }
)
