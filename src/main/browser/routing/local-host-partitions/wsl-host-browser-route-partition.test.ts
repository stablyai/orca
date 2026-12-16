import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  configureBrowserRoutePartitionBindingsForOrcaProfile,
  currentBrowserRoutePartitionBindingStore
} from '../partitions/browser-route-partition-binding-runtime'
import { isBrowserRoutePartitionRetainedByAnyOwner } from '../partitions/browser-route-partition-retention'
import { reserveWslHostBrowserRoutePartitions } from './wsl-host-browser-route-partition'

let profileDirectory: string
vi.mock('electron', () => ({ app: { getPath: () => profileDirectory } }))
vi.mock('../../sessions/profiles/browser-session-registry', () => ({ browserSessionRegistry: {} }))

it('holds the entire WSL batch and rolls back binding overflow without evicting its oldest jar', () => {
  profileDirectory = mkdtempSync(join(tmpdir(), 'orca-wsl-bindings-'))
  const storage = {
    orcaProfileId: 'local',
    storageScope: 'a'.repeat(64),
    authorityConnectionIdentity: 'authority',
    pairingAuthorityConnectionIdentity: 'pairing'
  }
  configureBrowserRoutePartitionBindingsForOrcaProfile({ orcaProfileId: 'local', profileDirectory })
  const ids = Array.from({ length: 512 }, (_, index) => String(index))
  const bindings = currentBrowserRoutePartitionBindingStore()
  try {
    expect(() => reserveWslHostBrowserRoutePartitions(storage, [...ids, 'extra'])).toThrow(
      'browser_route_partition_binding_capacity'
    )
    expect(bindings.listBindings().size).toBe(0)
    const batch = reserveWslHostBrowserRoutePartitions(storage, ids)
    try {
      expect(batch.partitions.every(isBrowserRoutePartitionRetainedByAnyOwner)).toBe(true)
      expect(() => reserveWslHostBrowserRoutePartitions(storage, ['new'])).toThrow(
        'browser_route_partition_binding_capacity'
      )
      expect([...bindings.listBindings().keys()]).toEqual(batch.partitions)
    } finally {
      batch.release()
    }
    expect(batch.partitions.some(isBrowserRoutePartitionRetainedByAnyOwner)).toBe(false)
    const skipped = reserveWslHostBrowserRoutePartitions(storage, ['skipped'], () => false)
    skipped.release()
    expect([...bindings.listBindings().keys()]).toEqual(batch.partitions)
    const evicted = batch.partitions[0]
    bindings.remove([evicted])
    mkdirSync(join(profileDirectory, 'Partitions', evicted.slice('persist:'.length)), {
      recursive: true
    })
    const retry = reserveWslHostBrowserRoutePartitions(storage, ['0', 'new'], (id) => id !== '0')
    try {
      expect(retry.partitions[0]).toBe(evicted)
      expect(isBrowserRoutePartitionRetainedByAnyOwner(evicted)).toBe(false)
      expect(bindings.listBindings().has(evicted)).toBe(false)
      expect(bindings.get(retry.partitions[1])).toBeTruthy()
      expect(() => reserveWslHostBrowserRoutePartitions(storage, ['0'])).toThrow(
        'browser_route_partition_binding_store_invalid'
      )
    } finally {
      retry.release()
    }
  } finally {
    rmSync(profileDirectory, { recursive: true, force: true })
  }
})
