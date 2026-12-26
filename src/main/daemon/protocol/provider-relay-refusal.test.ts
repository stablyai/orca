import { Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import { answerDaemonControlRequest } from '../server/daemon-control-request'
import { DaemonPendingRequests } from '../transport/client/daemon-client-pending-requests'
import type { RpcResponse } from './daemon-rpc-contract'
import { ProviderRelayRefusedError, readProviderRelayRefusal } from './provider-relay-refusal'

const REFUSALS = [
  ['relay_not_found', 'Relay not found'],
  ['relay_not_attached', 'Relay not attached to this client'],
  ['relay_input_full', 'Relay input is full'],
  ['relay_spawn_unproven', 'Provider relay started but its exit is unproven']
] as const

async function daemonReply(error: Error): Promise<object> {
  const socket = new Socket()
  const write = vi.spyOn(socket, 'write').mockReturnValue(true)
  await answerDaemonControlRequest(
    socket,
    { id: '1', type: 'relayList' },
    () => Promise.reject(error),
    () => {}
  )
  return JSON.parse(String(write.mock.calls[0][0]))
}

function appError(reply: object): Promise<unknown> {
  const response: RpcResponse = JSON.parse(JSON.stringify(reply))
  const pending = new DaemonPendingRequests()
  return new Promise((reject) => {
    pending.add('1', { resolve: () => {}, reject, cancelDeadline: () => {} })
    pending.settle(response)
  })
}

// A misread refusal starts a second agent beside a live one, or never reopens a finished chat.
it.each(REFUSALS)('keeps %s across released and current daemons', async (refusal, sentence) => {
  const current = await daemonReply(new ProviderRelayRefusedError(refusal))
  expect(current).toEqual({ id: '1', ok: false, error: sentence, relayRefusal: refusal })
  const released = { id: '1', ok: false, error: sentence }

  for (const reply of [current, released, { ...released, relayRefusal: 'from_a_newer_daemon' }]) {
    const error = await appError(reply)
    expect(readProviderRelayRefusal(error)).toBe(refusal)
    expect(error).toMatchObject({ name: 'DaemonProtocolError', message: sentence })
  }
})

it('reads no refusal from any other failure', async () => {
  const reply = await daemonReply(new Error('Relay not found: r-1'))
  expect(reply).toEqual({ id: '1', ok: false, error: 'Relay not found: r-1' })
  expect(readProviderRelayRefusal(await appError(reply))).toBeUndefined()
})
