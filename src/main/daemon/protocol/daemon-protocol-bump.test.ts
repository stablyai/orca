import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import contractJson from '../../../shared/remote-runtime/orcad-distribution/local-build-compatibility-contract.json'
import { LOCAL_BUILD_COMPATIBILITY_CONTRACT } from '../../../shared/remote-runtime/orcad-distribution/local-build-compatibility-contract'
import {
  MAX_LOCAL_BUILD_COMPATIBILITY_VERSIONS,
  parseLocalBuildCompatibility
} from '../../../shared/remote-runtime/orcad-distribution/local-build-compatibility'
import { PREVIOUS_DAEMON_PROTOCOL_VERSIONS, PROTOCOL_VERSION } from './daemon-protocol-version'
import {
  PROVIDER_RELAY_CAPABILITIES_BY_PROTOCOL,
  providerRelayCapabilities,
  providerRelayRequirementsMet
} from './daemon-provider-relay-protocol'

// Why: an app adopts a running daemon of its own protocol even from an older bundle. Add a row
// with a PROTOCOL_VERSION bump; never edit a shipped one, or that daemon silently lacks it.
const SHIPPED: Record<number, string[]> = {
  63: ['providerRelay'],
  64: ['providerRelay', 'providerRelayKeep', 'providerRelayAcks'],
  65: ['providerRelay', 'providerRelayKeep', 'providerRelayAcks', 'toolRelayFront'],
  68: [
    'providerRelay',
    'providerRelayKeep',
    'providerRelayAcks',
    'toolRelayFront',
    'providerRelayUnclaimedClose'
  ]
}

it('a relay capability ships only with a daemon protocol bump', () => {
  const newest = Math.max(...Object.keys(SHIPPED).map(Number))
  expect(PROVIDER_RELAY_CAPABILITIES_BY_PROTOCOL).toEqual(SHIPPED)
  expect(newest).toBeLessThanOrEqual(PROTOCOL_VERSION)
  expect(providerRelayCapabilities(PROTOCOL_VERSION)).toEqual(SHIPPED[newest])
  expect(providerRelayCapabilities(63)).toEqual(SHIPPED[63])
  expect(providerRelayCapabilities(62)).toEqual([])
})

// A kept agent whose tools need the front must never be reattached where nothing serves it: through
// a newer daemon's client (relays only), or by a build that doesn't know the requirement.
it('a relay needing the tool front is reattached only where the front is served', () => {
  expect(providerRelayRequirementsMet({})).toBe(true)
  expect(providerRelayRequirementsMet({ requires: ['toolRelayFront'] })).toBe(true)
  expect(providerRelayRequirementsMet({ requires: ['toolRelayFront'] }, false)).toBe(false)
  expect(providerRelayRequirementsMet({ requires: ['toolRelayFront', 'later'] })).toBe(false)
})

// Packaging says hello to the built daemon with the contract's version, which must match its own.
it('the build compatibility contract follows the daemon protocol', () => {
  const attachable = [...PREVIOUS_DAEMON_PROTOCOL_VERSIONS, PROTOCOL_VERSION]
  for (const contract of [LOCAL_BUILD_COMPATIBILITY_CONTRACT, contractJson]) {
    expect(contract.daemonProtocolVersion).toBe(PROTOCOL_VERSION)
    expect(contract.attachableDaemonProtocolVersions).toEqual(attachable)
  }
})

// A switch to a local build reads its metadata, written from this contract, back through the parser.
// The parser must take what packaging writes, with room for the newer builds a running one switches to.
it("the parser accepts our own build's compatibility metadata", () => {
  const written = {
    ...LOCAL_BUILD_COMPATIBILITY_CONTRACT,
    buildId: '1.0.0-abc-arm64',
    version: '1.0.0',
    commit: 'abc',
    platform: 'darwin',
    architecture: 'arm64'
  }
  expect(() => parseLocalBuildCompatibility(written)).not.toThrow()
  for (const list of [
    LOCAL_BUILD_COMPATIBILITY_CONTRACT.attachableDaemonProtocolVersions,
    LOCAL_BUILD_COMPATIBILITY_CONTRACT.readableStateSchemaVersions
  ]) {
    expect(list.length * 2).toBeLessThanOrEqual(MAX_LOCAL_BUILD_COMPATIBILITY_VERSIONS)
  }
})

it('native/orca-terminal-host matches PROTOCOL_VERSION', () => {
  const rustProtocol = readFileSync(
    resolve(__dirname, '../../../../native/orca-terminal-host/src/protocol.rs'),
    'utf8'
  )
  const match = rustProtocol.match(/pub const PROTOCOL_VERSION:\s*u32\s*=\s*(\d+);/)
  expect(Number(match?.[1])).toBe(PROTOCOL_VERSION)
})
