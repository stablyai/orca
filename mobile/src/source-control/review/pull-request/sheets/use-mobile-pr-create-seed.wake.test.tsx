// Opening Create PR may start the host's stopped WSL distro; a reconnect re-running its seed before
// the draft lands must not (E9).
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMobilePrCreateSeed } from './use-mobile-pr-create-seed'

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
})

it('wakes for the sheet opening, not for a reconnect before the seed lands', async () => {
  const before = createFakeRpcClient()
  const after = createFakeRpcClient()
  const noRef = { current: null }
  function Sheet({ client }: { client: RpcClient }) {
    useMobilePrCreateSeed({
      client,
      gitBranch: 'feature',
      worktreeId: 'repo-1::/src/app',
      statusRef: noRef,
      commitsAheadRef: noRef,
      kept: false,
      onSeeded: () => {},
      onError: () => {}
    })
    return null
  }
  const wakes = (client: typeof before) =>
    client.requests
      .filter((request) => request.method === 'hostedReview.getCreationEligibility')
      .map((request) => {
        const params = request.args[1]
        return typeof params === 'object' && params !== null && 'wakeWslDistro' in params
      })

  await act(async () => {
    renderer = create(createElement(Sheet, { client: before }))
  })
  await act(async () => renderer!.update(createElement(Sheet, { client: after })))

  expect([...wakes(before), ...wakes(after)]).toEqual([true, false])
})
