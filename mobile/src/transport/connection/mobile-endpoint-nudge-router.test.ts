import { describe, expect, it, vi } from 'vitest'
import { MobileEndpointNudgeRouter } from './mobile-endpoint-nudge-router'
import type { RelayReconnectController } from '../relay/mobile-relay-reconnect-controller'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'

function createRouter(readLocalNetwork: () => Promise<string | null>) {
  const onNetworkMoved = vi.fn()
  const router = new MobileEndpointNudgeRouter({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the router only hands it to the controller stub.
    logical: {} as StableLogicalRpcClient,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the router only calls handleActiveNudge.
    controller: { handleActiveNudge: () => {} } as unknown as RelayReconnectController,
    isStopped: () => false,
    isForeground: () => true,
    setForeground: () => {},
    hedgeNetworkChange: () => {},
    scheduleDirectProbe: () => {},
    readLocalNetwork,
    onNetworkChange: () => {},
    onNetworkMoved,
    onLocalNetworkArrival: () => {}
  })
  return { router, onNetworkMoved }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('MobileEndpointNudgeRouter network moves', () => {
  it('reports a move once, not for every repeated nudge on the same network', async () => {
    let network: string | null = 'home-wifi'
    const { router, onNetworkMoved } = createRouter(async () => network)
    await settle()

    // iOS repeats connected callbacks for an unchanged network.
    router.nudge('network-change')
    router.nudge('network-change')
    await settle()
    expect(onNetworkMoved).not.toHaveBeenCalled()

    network = null
    router.nudge('network-change')
    await settle()
    expect(onNetworkMoved).toHaveBeenCalledTimes(1)

    // Android on IPv4-less cellular nudges every minute with the same null fingerprint.
    router.nudge('network-change')
    router.nudge('network-change')
    await settle()
    expect(onNetworkMoved).toHaveBeenCalledTimes(1)

    network = 'home-wifi'
    router.nudge('network-change')
    await settle()
    expect(onNetworkMoved).toHaveBeenCalledTimes(2)
  })
})
