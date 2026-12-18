import { describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { HostEndpoint } from '../../host-catalog/host-endpoints'
import {
  hostEndpointCandidates,
  hostEndpointProbeTimeoutMs,
  openFirstReachableHostEndpoint,
  rotateHostEndpointCandidates
} from './host-endpoint-selection'

const LAN: HostEndpoint = { address: 'ws://192.168.1.5:6768', kind: 'lan' }
const OTHER_LAN: HostEndpoint = { address: 'ws://192.168.1.9:6768', kind: 'lan' }
const TAILNET: HostEndpoint = { address: 'ws://100.101.1.2:6768', kind: 'tailscale' }
const CUSTOM: HostEndpoint = { address: 'wss://orca.example.com:443', kind: 'custom' }

describe('host endpoint selection', () => {
  it('keeps the saved order but starts with the last good route on this network', () => {
    expect(hostEndpointCandidates([LAN, TAILNET, OTHER_LAN], LAN.address, null)).toEqual([
      TAILNET,
      OTHER_LAN
    ])
    expect(
      hostEndpointCandidates([LAN, TAILNET, OTHER_LAN], LAN.address, OTHER_LAN.address)
    ).toEqual([OTHER_LAN, TAILNET])
  })

  it('never retries the endpoint already dialing', () => {
    expect(hostEndpointCandidates([LAN], LAN.address, LAN.address)).toEqual([])
  })

  it('gives LAN routes a shorter probe than off-LAN routes', () => {
    expect(hostEndpointProbeTimeoutMs(LAN)).toBe(3_000)
    expect(hostEndpointProbeTimeoutMs(TAILNET)).toBe(6_000)
  })

  it('rotates the start so a retry reaches routes the last round missed', () => {
    const routes = [LAN, TAILNET, OTHER_LAN]
    expect(rotateHostEndpointCandidates(routes, 1)).toEqual([TAILNET, OTHER_LAN, LAN])
    expect(rotateHostEndpointCandidates(routes, 4)).toEqual([TAILNET, OTHER_LAN, LAN])
    expect(rotateHostEndpointCandidates([], 2)).toEqual([])
  })

  it('does not start a probe the remaining budget would cut short', async () => {
    let clock = 0
    const dialed: string[] = []
    const openDirect = (address: string) => {
      dialed.push(address)
      const client = createFakeRpcClient({ getState: () => 'connecting' })
      queueMicrotask(() => {
        clock += address === LAN.address ? 3_000 : 6_000
        client.pushState('disconnected')
      })
      return client
    }

    const picked = await openFirstReachableHostEndpoint({
      candidates: [LAN, TAILNET, CUSTOM],
      openDirect,
      signal: new AbortController().signal,
      budgetMs: 12_000,
      now: () => clock
    })

    expect(picked).toBeNull()
    expect(dialed).toEqual([LAN.address, TAILNET.address])
    expect(clock).toBe(9_000)
  })

  it('falls back past dead routes to the first authenticated endpoint', async () => {
    const dialed: string[] = []
    const closed = new Map<string, ReturnType<typeof vi.fn>>()
    const openDirect = (address: string) => {
      dialed.push(address)
      const client = createFakeRpcClient({ getState: () => 'connecting' })
      const close = vi.fn()
      closed.set(address, close)
      client.close = close
      queueMicrotask(() =>
        client.pushState(address === TAILNET.address ? 'connected' : 'disconnected')
      )
      return client
    }

    const picked = await openFirstReachableHostEndpoint({
      candidates: [LAN, TAILNET],
      openDirect,
      signal: new AbortController().signal,
      budgetMs: 12_000
    })

    expect(dialed).toEqual([LAN.address, TAILNET.address])
    expect(picked?.endpoint.address).toBe(TAILNET.address)
    expect(closed.get(LAN.address)).toHaveBeenCalledOnce()
    expect(closed.get(TAILNET.address)).not.toHaveBeenCalled()
  })

  it('returns nothing when cancelled before the first dial', async () => {
    const openDirect = vi.fn()
    const controller = new AbortController()
    controller.abort()

    await expect(
      openFirstReachableHostEndpoint({
        candidates: [LAN],
        openDirect,
        signal: controller.signal,
        budgetMs: 12_000
      })
    ).resolves.toBeNull()
    expect(openDirect).not.toHaveBeenCalled()
  })
})
