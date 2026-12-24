import { expect, it } from 'vitest'
import {
  readClientWriteAnswer,
  rememberClientWrite
} from '../../../../src/main/runtime/rpc/methods/client-writes/client-write-answers'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { sendRememberedWrite } from './remembered-write'
import { markRpcDeliveryUnknown } from './rpc-delivery-ambiguity'

const METHOD = 'github.createIssue'
const issue = { ok: true, number: 28 }

/** A phone that loses the reply while the write still runs, against the host's real memory. */
function loseReply({ restarts = false, onServer = false } = {}) {
  const lost = markRpcDeliveryUnknown(new Error('Connection interrupted'))
  let runs = 0
  let finish = () => {}
  const written = new Promise<void>((resolve) => {
    finish = resolve
  })
  let host = { runtime: {}, pairedDeviceId: 'phone' }
  let writeId = ''
  const client = {
    ...createFakeRpcClient(),
    sendRequest: async () => {
      const answer = readClientWriteAnswer(METHOD, writeId, host)
      finish()
      return answer
        ? rpcSuccess('ask', await answer)
        : { id: 'ask', ok: false as const, error: { code: 'unknown_write', message: 'Unknown' } }
    }
  }
  const reply = sendRememberedWrite(client, { method: METHOD }, async (_host, clientWriteId) => {
    writeId = clientWriteId
    void rememberClientWrite(METHOD, clientWriteId, host, async () => {
      runs += 1
      await written
      return issue
    })
    if (restarts) {
      host = { runtime: {}, pairedDeviceId: 'phone' }
    }
    if (onServer) {
      return {
        id: 'send',
        ok: false,
        error: { code: 'remote_runtime_unavailable', message: 'Reset' }
      }
    }
    throw lost
  })
  return { lost, reply, runs: () => runs }
}

it.each([
  ['the phone lost its connection', {}],
  ['the desktop lost its server', { onServer: true }]
])('gets the answer of a write still running when %s', async (_label, loss) => {
  const write = loseReply(loss)
  await expect(write.reply).resolves.toMatchObject({ ok: true, result: issue })
  expect(write.runs()).toBe(1)
})

it('never writes again when a restarted host no longer knows', async () => {
  const write = loseReply({ restarts: true })
  await expect(write.reply).rejects.toBe(write.lost)
  expect(write.runs()).toBe(1)
})
