import { describe, expect, it } from 'vitest'
import { StoredHostProfileSchema, type StoredHostProfile } from './host-profile'
import {
  appendHostEndpoint,
  classifyHostEndpointKind,
  hostEndpoints,
  mergePairedHostProfile,
  normalizeHostEndpoints,
  replacePrimaryHostEndpoint,
  HOST_ENDPOINT_LIMIT
} from './host-endpoints'

const LAN = 'ws://192.168.1.5:6768'
const TAILNET = 'ws://100.101.1.2:6768'

function storedHost(overrides: Partial<StoredHostProfile> = {}): StoredHostProfile {
  return {
    id: 'host-1',
    name: 'Desk',
    endpoint: LAN,
    publicKeyB64: 'pk',
    lastConnected: 1,
    ...overrides
  }
}

describe('host endpoints', () => {
  it('reads a row saved before lists existed as its single address', () => {
    const parsed = StoredHostProfileSchema.parse(storedHost())

    expect(hostEndpoints(parsed)).toEqual([{ address: LAN, kind: 'lan' }])
  })

  it('drops only an unusable saved route and keeps the host', () => {
    const parsed = StoredHostProfileSchema.parse({
      ...storedHost(),
      endpoints: [
        { address: '', kind: 'lan' },
        { address: TAILNET, kind: 'tailscale' }
      ]
    })

    expect(hostEndpoints(parsed)).toEqual([
      { address: LAN, kind: 'lan' },
      { address: TAILNET, kind: 'tailscale' }
    ])
  })

  it('keeps the primary address first and drops duplicates', () => {
    const parsed = StoredHostProfileSchema.parse({
      ...storedHost({ endpoint: TAILNET }),
      endpoints: [
        { address: LAN, kind: 'lan' },
        { address: TAILNET, kind: 'tailscale', label: 'Home' },
        { address: LAN, kind: 'lan' }
      ]
    })

    expect(hostEndpoints(parsed)).toEqual([
      { address: TAILNET, kind: 'tailscale', label: 'Home' },
      { address: LAN, kind: 'lan' }
    ])
  })

  it('appends the address proven by a re-pair without creating another host', () => {
    const existing = StoredHostProfileSchema.parse(storedHost())
    const incoming = StoredHostProfileSchema.parse({
      ...existing,
      endpoint: TAILNET
    })

    const merged = mergePairedHostProfile(incoming, existing)

    expect(merged.id).toBe(existing.id)
    expect(merged.endpoint).toBe(LAN)
    expect(merged.endpoints?.map((endpoint) => endpoint.address)).toEqual([LAN, TAILNET])
  })

  it('keeps the existing origin and the proven address when the list is full', () => {
    const endpoints = Array.from({ length: HOST_ENDPOINT_LIMIT }, (_, index) => ({
      address: `ws://192.168.1.${10 + index}:6768`,
      kind: 'lan' as const
    }))
    const existing = StoredHostProfileSchema.parse(
      storedHost({ directEndpointOrigin: 'manual', endpoints })
    )
    const incoming = StoredHostProfileSchema.parse(storedHost({ endpoint: TAILNET }))

    const merged = mergePairedHostProfile(incoming, existing)

    expect(merged.directEndpointOrigin).toBe('manual')
    expect(merged.endpoint).toBe(LAN)
    expect(merged.endpoints).toHaveLength(HOST_ENDPOINT_LIMIT)
    expect(merged.endpoints?.some((endpoint) => endpoint.address === TAILNET)).toBe(true)
  })

  it('promotes a saved address without losing the others', () => {
    const host = storedHost({
      endpoint: LAN,
      endpoints: [
        { address: LAN, kind: 'lan' },
        { address: TAILNET, kind: 'tailscale' }
      ]
    })

    expect(replacePrimaryHostEndpoint(host, TAILNET)).toMatchObject({
      endpoint: TAILNET,
      endpoints: [
        { address: TAILNET, kind: 'tailscale' },
        { address: LAN, kind: 'lan' }
      ]
    })
  })

  it('inserts a newly added route by kind priority after the primary', () => {
    const host = storedHost({
      endpoint: TAILNET,
      endpoints: [{ address: TAILNET, kind: 'tailscale' }]
    })

    expect(appendHostEndpoint(host, LAN).map((endpoint) => endpoint.address)).toEqual([
      TAILNET,
      LAN
    ])
  })

  it('classifies local names as LAN and tailnet addresses as Tailscale', () => {
    expect(classifyHostEndpointKind(LAN)).toBe('lan')
    expect(classifyHostEndpointKind('ws://macbook.local:6768')).toBe('lan')
    expect(classifyHostEndpointKind(TAILNET)).toBe('tailscale')
    expect(classifyHostEndpointKind('wss://orca.example.com:443')).toBe('custom')
  })

  it('caps a persisted list at eight routes', () => {
    const endpoints = Array.from({ length: 10 }, (_, index) => ({
      address: `ws://192.168.1.${index + 1}:6768`,
      kind: 'lan' as const
    }))

    expect(normalizeHostEndpoints(endpoints).map((endpoint) => endpoint.address)).toEqual(
      endpoints.slice(0, 8).map((endpoint) => endpoint.address)
    )
  })
})
