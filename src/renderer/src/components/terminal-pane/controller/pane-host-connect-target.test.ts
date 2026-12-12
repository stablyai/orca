import { expect, it } from 'vitest'
import { paneHostConnectTarget } from './pane-host-connect-target'

const on = (environmentId: string | null) => ({ getRuntimeEnvironmentId: () => environmentId })

it('offers Connect for a pane on the owner host while it waits on the user', () => {
  expect(
    paneHostConnectTarget({
      awaitingConnect: true,
      ownerEnvironmentId: 'wsl-1',
      transport: on('wsl-1')
    })
  ).toBe('wsl-1')
})

it('keeps the normal error UI for a pane on another server, or a bridged pane', () => {
  for (const transport of [on('server-2'), on(null)]) {
    expect(
      paneHostConnectTarget({ awaitingConnect: true, ownerEnvironmentId: 'wsl-1', transport })
    ).toBeNull()
  }
})

it('offers nothing once the host no longer waits on the user', () => {
  expect(
    paneHostConnectTarget({
      awaitingConnect: false,
      ownerEnvironmentId: 'wsl-1',
      transport: on('wsl-1')
    })
  ).toBeNull()
})
