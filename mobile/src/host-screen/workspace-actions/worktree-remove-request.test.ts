import { expect, it } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { RpcClientRequestTracker } from '../../transport/rpc/rpc-client-request-tracker'
import { requestWorktreeRemove } from './worktree-remove-request'

async function outcomeOf(result: unknown) {
  const client = createFakeRpcClient()
  const outcome = requestWorktreeRemove(
    client,
    { worktreeId: 'repo::/w/feature' },
    { runHooks: false, force: true },
    () => {}
  )
  client.requests[0].resolve(rpcSuccess('1', result))
  return await outcome
}

it('tells a kept workspace from an accepted delete, and never fails a delete over an unknown reply', async () => {
  const kept = { removed: false, replacementCheckoutAtPath: true }
  expect(await outcomeOf(kept)).toEqual({ accepted: false, kept: 'listed' })
  expect(await outcomeOf({ ...kept, replacementCheckoutUnconfirmed: true })).toEqual({
    accepted: false,
    kept: 'unconfirmed'
  })
  // Still deleting in the background is not kept; older hosts and odd replies are plain acceptances.
  for (const accepted of [
    { removed: true },
    { removed: false, removing: true },
    { removed: true, replacementCheckoutAtPath: 'yes', replacementCheckoutUnconfirmed: true },
    {},
    null,
    undefined
  ]) {
    expect(await outcomeOf(accepted)).toEqual({ accepted: true })
  }
})

// Data loss: a forced delete queued on a dead connection would run minutes later, on reconnect. The
// computer's page can't tell, since it only holds a snapshot of the connection.
it.each(['repo::/w/feature', 'folder:f1'])(
  'never queues the delete of %s for a reconnect',
  async (worktreeId) => {
    const sent: string[] = []
    let reconnect = () => {}
    const connection = new RpcClientRequestTracker({
      nextId: () => '1',
      getState: () => 'reconnecting',
      waitForConnected: () => new Promise((resolve) => (reconnect = resolve)),
      sendFrame: (frame) => sent.push(frame.method) > 0
    })
    const client = {
      ...createFakeRpcClient(),
      sendRequest: connection.sendRequest.bind(connection)
    }
    const outcome = requestWorktreeRemove(
      client,
      { worktreeId },
      { runHooks: false, force: true },
      () => {}
    ).catch((error: Error) => error.message)
    reconnect()
    await new Promise((resolve) => setImmediate(resolve))
    expect(sent).toEqual([])
    expect(await outcome).toMatch(/^Not connected: /)
  }
)
