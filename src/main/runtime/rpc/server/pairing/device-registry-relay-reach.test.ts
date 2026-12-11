// A phone paired from a Relay offer with no address is stored Relay-only, so it never widens the
// listener at a later launch (#36632); a LAN offer of the same pending code widens it, never back.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from './device-registry'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-device-registry-relay-reach-'))
})

afterEach(() => {
  removeTreeSync(dir)
})

it('keeps Relay reach across a reload and widens a reused pending code only to network', () => {
  const registry = new DeviceRegistry(dir)
  const relayOnly = registry.getOrCreatePendingDevice('Phone', 'mobile', 'relay')
  expect(new DeviceRegistry(dir).listDevices()[0]?.pairingReach).toBe('relay')

  // The same pending code offered again over LAN reaches the network from then on.
  const widened = registry.getOrCreatePendingDevice('Phone', 'mobile', 'network')
  expect(widened.deviceId).toBe(relayOnly.deviceId)
  expect(widened.pairingReach).toBe('network')
  // A later Relay-only offer never narrows a code already handed out for the LAN.
  expect(registry.getOrCreatePendingDevice('Phone', 'mobile', 'relay').pairingReach).toBe('network')
})
