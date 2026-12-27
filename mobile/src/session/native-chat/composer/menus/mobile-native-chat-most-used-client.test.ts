import { describe, expect, it } from 'vitest'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcResponse } from '../../../../transport/rpc/rpc-wire-types'
import {
  latestMobileNativeChatMostUsed,
  recordMobileNativeChatUse,
  refreshMobileNativeChatMostUsed
} from './mobile-native-chat-most-used-client'

const reply = (count: number) => ({
  limit: 3,
  uses: [{ key: 'command:review', count, lastUsedAt: 1_000 }]
})
const ok = (result: unknown): RpcResponse => ({ id: '1', ok: true, result })
const refused = (code: string): RpcResponse => ({
  id: '1',
  ok: false,
  error: { code, message: code }
})

function computer() {
  const answers: { resolve: (response: RpcResponse) => void; reject: (error: Error) => void }[] = []
  const client: RpcClient = {
    ...createFakeRpcClient(),
    sendRequest: () =>
      new Promise<RpcResponse>((resolve, reject) => {
        answers.push({ resolve, reject })
      })
  }
  return { client, answers }
}

describe('the phone copy of the most used counts', () => {
  // Wire break: a refusal other than "no such method" must not turn counting off.
  it('is off for a computer without the feature, and survives any other failure', async () => {
    const { client, answers } = computer()
    const read = async (settle: (answer: (typeof answers)[number]) => void) => {
      const done = refreshMobileNativeChatMostUsed(client)
      settle(answers.at(-1)!)
      await done
      return latestMobileNativeChatMostUsed(client)
    }
    expect(await read((answer) => answer.resolve(ok(reply(1))))).toEqual(reply(1))
    expect(await read((answer) => answer.resolve(refused('internal_error')))).toEqual(reply(1))
    expect(await read((answer) => answer.reject(new Error('closed')))).toEqual(reply(1))
    expect(await read((answer) => answer.resolve(refused('method_not_found')))).toBeNull()
  })

  // Race: a slow read sent before a use must not bring back the older counts.
  it('keeps the newer counts when an older read answers late', async () => {
    const { client, answers } = computer()
    const read = refreshMobileNativeChatMostUsed(client)
    const record = recordMobileNativeChatUse(client, { kind: 'command', name: 'review' })
    answers[1]!.resolve(ok(reply(2)))
    await record
    answers[0]!.resolve(ok(reply(1)))
    await read
    expect(latestMobileNativeChatMostUsed(client)).toEqual(reply(2))
  })
})
