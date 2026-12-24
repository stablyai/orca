import { expect, it } from 'vitest'
import { runReplayableWrite } from '../../../../src/main/runtime/rpc/methods/replayable-write'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { markRpcDeliveryUnknown } from './rpc-delivery-ambiguity'
import { sendReplayableWrite, type ReplayableWriteFields } from './replayable-write'
import type { RpcResponse } from './rpc-wire-types'

const CAPABILITY = 'issue.create-replay.v1'
const issue = { ok: true, number: 28 }

/** The host's real memory behind a phone whose first reply is lost while the write still runs. */
function writeWithLostReply(host: { capabilities: string[]; restarts: boolean }) {
  const lost = markRpcDeliveryUnknown(new Error('Connection interrupted'))
  let runs = 0
  let finish = () => {}
  const written = new Promise<void>((resolve) => {
    finish = resolve
  })
  const boot = () => ({ runtime: {}, pairedDeviceId: 'phone' })
  let context = boot()
  const client = {
    ...createFakeRpcClient(),
    sendRequest: async () => rpcSuccess('status', { capabilities: host.capabilities })
  }
  let sends = 0
  const send = async (fields: ReplayableWriteFields): Promise<RpcResponse> => {
    const answer = runReplayableWrite('github.createIssue', fields, context, async () => {
      runs += 1
      await written
      return issue
    })
    sends += 1
    if (sends > 1) {
      finish()
      return answer.then(
        (result) => rpcSuccess('create', result),
        (error: Error) => ({
          id: 'create',
          ok: false,
          error: { code: 'x', message: error.message }
        })
      )
    }
    if (host.restarts) {
      context = boot()
    }
    throw lost
  }
  return {
    lost,
    runs: () => runs,
    reply: sendReplayableWrite(
      client,
      { mutationId: 'mutation-1', params: {}, capability: CAPABILITY },
      send
    )
  }
}

it('gives a lost reply the answer of the write that is still running', async () => {
  const write = writeWithLostReply({ capabilities: [CAPABILITY], restarts: false })
  await expect(write.reply).resolves.toMatchObject({ ok: true, result: issue })
  expect(write.runs()).toBe(1)
})

it.each([
  ['an older host', { capabilities: [], restarts: false }],
  ['a restarted host', { capabilities: [CAPABILITY], restarts: true }]
])('never writes a second time on %s', async (_label, host) => {
  const write = writeWithLostReply(host)
  await expect(write.reply).rejects.toBe(write.lost)
  expect(write.runs()).toBe(1)
})
