import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as secureFile from '../../../../../shared/secure-storage/secure-file'
import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from './device-registry'
import { mergeDeviceRegistrySave } from './device-registry-disk-merge'
import * as projectAccess from './device-project-access'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-project-access-'))
})

afterEach(() => {
  vi.restoreAllMocks()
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

it("adopts another writer's access edit and never writes the old access back", () => {
  const here = new DeviceRegistry(dir)
  const link = here.addDevice('Link', 'runtime', 'network', [], { projectAccess: { kind: 'all' } })
  const onChange = vi.fn()
  here.setOnPairedDevicesChanged(onChange)

  new DeviceRegistry(dir).setProjectAccess(link.deviceId, { kind: 'projects', repoIds: ['x'] })
  here.listDevices({ fresh: true })
  expect(here.effectiveProjectAccessOf(here.getDevice(link.deviceId)!)).toEqual({
    kind: 'projects',
    repoIds: ['x']
  })
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ projectAccessChangedIds: [link.deviceId] })
  )

  // A later save here must not widen the row back on disk.
  here.addDevice('Other', 'runtime', 'network', [])
  const reloaded = new DeviceRegistry(dir)
  expect(reloaded.effectiveProjectAccessOf(reloaded.getDevice(link.deviceId)!)).toEqual({
    kind: 'projects',
    repoIds: ['x']
  })
})

it('takes an access save the directory sync failed after as applied', () => {
  const registry = new DeviceRegistry(dir)
  const link = registry.addDevice('Link', 'runtime', 'network', [], {
    projectAccess: { kind: 'all' }
  })
  const write = secureFile.writeDurableSecureJsonFile
  vi.spyOn(secureFile, 'writeDurableSecureJsonFile').mockImplementationOnce((...args) => {
    write(...args)
    throw new Error('EIO: directory fsync')
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})

  expect(registry.setProjectAccess(link.deviceId, { kind: 'projects', repoIds: ['x'] })).toEqual({
    kind: 'changed',
    deviceIds: [link.deviceId]
  })
  expect(registry.effectiveProjectAccessOf(registry.getDevice(link.deviceId)!)).toEqual({
    kind: 'projects',
    repoIds: ['x']
  })
})

it('keeps an explicit access request over a concurrent disk edit with the same old value', () => {
  const registry = new DeviceRegistry(dir)
  const link = registry.addDevice('Link', 'runtime', 'network', [], {
    projectAccess: { kind: 'projects', repoIds: ['x'] }
  })
  const requested = { ...link, projectAccess: { kind: 'projects' as const, repoIds: ['x'] } }
  const disk = {
    devices: [{ ...link, projectAccess: { kind: 'all' as const } }],
    unreadable: false,
    doubtful: false,
    lostRows: false,
    corruptFilePending: false
  }

  const [kept] = mergeDeviceRegistrySave(
    [link],
    [requested],
    disk,
    new Set(),
    new Set([link.deviceId])
  )
  expect(kept.projectAccess).toEqual({ kind: 'projects', repoIds: ['x'] })
  // A bookkeeping save that edits no access still adopts the disk's.
  const [adopted] = mergeDeviceRegistrySave([link], [link], disk)
  expect(adopted.projectAccess).toEqual({ kind: 'all' })
})

it('re-plans an access edit when another writer narrows its creator before the save', () => {
  const here = new DeviceRegistry(dir)
  const creator = here.addDevice('Creator', 'runtime', 'network', [], {
    projectAccess: { kind: 'all' }
  })
  const minted = here.addDevice('Minted', 'runtime', 'network', [], {
    createdByDeviceId: creator.deviceId,
    projectAccess: { kind: 'projects', repoIds: ['x'] }
  })
  const plan = projectAccess.planProjectAccessChange
  vi.spyOn(projectAccess, 'planProjectAccessChange').mockImplementationOnce((...args) => {
    new DeviceRegistry(dir).setProjectAccess(creator.deviceId, { kind: 'projects', repoIds: ['x'] })
    return plan(...args)
  })

  expect(here.setProjectAccess(minted.deviceId, { kind: 'projects', repoIds: ['y'] })).toEqual({
    kind: 'limited-by-creator'
  })
  const reloaded = new DeviceRegistry(dir)
  expect(reloaded.effectiveProjectAccessOf(reloaded.getDevice(minted.deviceId)!)).toEqual({
    kind: 'projects',
    repoIds: ['x']
  })
})
