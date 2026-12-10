import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from './device-registry'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-project-access-'))
})

afterEach(() => {
  removeTreeSync(dir)
})

it('edits a whole link at once and never widens a link minted from its terminal', () => {
  const registry = new DeviceRegistry(dir)
  const accessOf = (deviceId: string) =>
    registry.effectiveProjectAccessOf(registry.getDevice(deviceId)!)
  const link = registry.addDevice('Link', 'runtime', 'network', [], {
    projectAccess: { kind: 'all' }
  })
  registry.updateLastSeen(link.deviceId)
  const publicKey = Buffer.from(nacl.sign.keyPair().publicKey).toString('base64')
  const browser = registry.forkDeviceKey(link.deviceId, publicKey, 'Browser')
  const minted = registry.addDevice('Minted', 'runtime', 'network', [], {
    createdByDeviceId: link.deviceId,
    projectAccess: { kind: 'projects', repoIds: ['x'] }
  })

  // Through the same value as the minted link's own, then back to full access.
  registry.setProjectAccess(link.deviceId, { kind: 'projects', repoIds: ['x'] })
  expect(accessOf(browser.deviceId)).toEqual({ kind: 'projects', repoIds: ['x'] })
  // The minted link stays capped by its own limit, so it is not named as changed.
  expect(registry.setProjectAccess(link.deviceId, { kind: 'all' })).toEqual({
    kind: 'changed',
    deviceIds: [link.deviceId, browser.deviceId]
  })
  expect(accessOf(browser.deviceId)).toEqual({ kind: 'all' })
  expect(accessOf(minted.deviceId)).toEqual({ kind: 'projects', repoIds: ['x'] })

  // Editing the browser's row edits the link it signed in with.
  registry.setProjectAccess(browser.deviceId, { kind: 'projects', repoIds: ['y'] })
  expect(accessOf(link.deviceId)).toEqual({ kind: 'projects', repoIds: ['y'] })
  expect(accessOf(minted.deviceId)).toEqual({ kind: 'projects', repoIds: [] })

  // The minted link cannot be widened past the link whose terminal made it.
  expect(registry.setProjectAccess(minted.deviceId, { kind: 'all' })).toEqual({
    kind: 'limited-by-creator'
  })
  expect(accessOf(minted.deviceId)).toEqual({ kind: 'projects', repoIds: [] })
  expect(registry.setProjectAccess(minted.deviceId, { kind: 'projects', repoIds: ['y'] })).toEqual({
    kind: 'changed',
    deviceIds: [minted.deviceId]
  })
})
