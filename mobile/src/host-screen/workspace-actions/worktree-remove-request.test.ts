import { expect, it } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { requestWorktreeRemove } from './worktree-remove-request'

async function outcomeOf(result: unknown) {
  const client = createFakeRpcClient()
  const outcome = requestWorktreeRemove(
    client,
    { worktreeId: 'repo::/w/feature' },
    { runHooks: false }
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
