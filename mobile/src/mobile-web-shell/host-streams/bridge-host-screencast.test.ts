import { describe, expect, it } from 'vitest'
import { clientFrame } from '../test-support/bridge-host-test-fakes'
import { harness, ID } from '../test-support/bridge-host-test-harness'
import { BRIDGE_SCREENCAST_BINARY_GRANT } from '../bridge/screencast/bridge-screencast-grant'

const SCREENCAST = 'browser.screencast'

function screencastSubscribe(id: string, wantsBinary?: boolean): string {
  return clientFrame({
    type: 'subscribe',
    id,
    method: SCREENCAST,
    params: { worktree: 'id:w', page: 'p' },
    ...(wantsBinary === undefined ? {} : { wantsBinary })
  })
}

// Without the binary grant, keep serving JSON and report locally; never silently grant a lane the route did not request.
describe('the binary lane is served only to a route granted it', () => {
  // The resolved grant list omits both unimplemented and unrequested capabilities; page-route-policy.test.ts pins that filter.
  it('hands it none when the route was not, and still opens the stream', () => {
    const bridge = harness({ ready: true, routeGrants: ['navigate', 'storage'] })
    const init = bridge.last()
    if (init.type !== 'init') {
      throw new Error(`expected init, got ${init.type}`)
    }
    // Upstream keeps adding grants; this case pins only the lane's absence, not the whole list.
    expect(init.grants.native).toEqual(expect.arrayContaining(['navigate', 'storage']))
    expect(init.grants.native).not.toContain(BRIDGE_SCREENCAST_BINARY_GRANT)
    bridge.host.receive(screencastSubscribe(ID, true))
    expect(bridge.diagnostics).toEqual([{ kind: 'binary-lane-refused', id: ID }])
    expect(bridge.client.streams[0]?.emitBinary).toBeNull()
    bridge.client.streams[0]?.emit({ type: 'ready' })
    expect(bridge.frames().filter((message) => message.type === 'event')).toHaveLength(1)
    expect(bridge.frames().filter((message) => message.type === 'error')).toEqual([])
  })

  it('says nothing about a page that never asked for the lane', () => {
    const bridge = harness({ ready: true, routeGrants: ['navigate', 'storage'] })
    bridge.host.receive(screencastSubscribe(ID))
    expect(bridge.diagnostics).toEqual([])
  })
})
