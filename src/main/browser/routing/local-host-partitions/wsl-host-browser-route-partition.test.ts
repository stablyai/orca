import { mkdtempSync, rmSync } from 'node:fs'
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
  } finally {
    rmSync(profileDirectory, { recursive: true, force: true })
  }
})
