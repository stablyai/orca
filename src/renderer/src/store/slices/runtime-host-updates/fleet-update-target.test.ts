import { describe, expect, it } from 'vitest'
import type {
  RuntimeEnvironmentStatus,
  RuntimeHostStatusSnapshot
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import type { RuntimeStatuses } from '../runtime-status/views/runtime-host-status-entry'
import {
  deriveFleetTarget,
  joinedFleetHostIds,
  reduceFleetTargetLatch,
  verifiedFleetHostSetKey
} from './fleet-update-target'

const available = (
  version: string,
  extra: { source?: 'local'; externallyManaged?: boolean } = {}
): UpdateStatus => ({ state: 'available', version, changelog: null, ...extra })

const statusEntry = (
  environmentId: string,
  verification: RuntimeHostStatusSnapshot['verification']
): RuntimeEnvironmentStatus => ({
  status: null,
  checkedAt: 1,
  snapshot: {
    environmentId,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    status: null,
    verification,
    transport: 'ready'
  }
})

describe('reduceFleetTargetLatch', () => {
  it('holds the offer through a background check and its errors, then releases it', () => {
    const statuses: [UpdateStatus, string | null][] = [
      [available('1.4.280'), '1.4.280'],
      [{ state: 'checking' }, '1.4.280'],
      [{ state: 'error', message: 'offline' }, '1.4.280'],
      [
        { state: 'error', message: 'install failed', version: '1.4.280', retryAction: 'install' },
        '1.4.280'
      ],
      [{ state: 'downloaded', version: '1.4.280' }, '1.4.280'],
      [available('1.4.281'), '1.4.281'],
      [{ state: 'not-available' }, null],
      [{ state: 'downloading', percent: 4, version: '1.4.282' }, '1.4.282'],
      [{ state: 'idle' }, null]
    ]
    let latch: string | null = null
    for (const [status, expected] of statuses) {
      latch = reduceFleetTargetLatch(latch, status)
      expect(latch).toBe(expected)
    }
  })

  it('ignores local and dedicated-channel builds and package-managed offers', () => {
    expect(reduceFleetTargetLatch('1.4.280', available('9.9.9', { source: 'local' }))).toBe(
      '1.4.280'
    )
    expect(
      reduceFleetTargetLatch(null, { state: 'downloaded', version: '9.9.9', source: 'local' })
    ).toBeNull()
    expect(reduceFleetTargetLatch(null, available('1.4.280', { externallyManaged: true }))).toBe(
      null
    )
  })

  it('falls back to the running version once nothing is latched', () => {
    expect(deriveFleetTarget({ state: 'checking' }, '1.4.280', '1.4.276')).toBe('1.4.280')
    expect(deriveFleetTarget({ state: 'not-available' }, '1.4.280', '1.4.276')).toBe('1.4.276')
    expect(deriveFleetTarget({ state: 'idle' }, null, null)).toBeNull()
  })
})

describe('fleet host sets', () => {
  it('keys only listed servers this pairing verified, sorted', () => {
    const statuses: RuntimeStatuses = new Map([
      ['b', statusEntry('b', 'verified')],
      ['a', statusEntry('a', 'verified')],
      ['c', statusEntry('c', 'unavailable')]
    ])
    const environments = ['b', 'c', 'a'].map((id) => publicRuntimeEnvironment({ id }))
    expect(verifiedFleetHostSetKey(environments, statuses)).toBe('a\nb')
  })

  it('reads only joined hosts for the same target, and everything otherwise', () => {
    const last = { target: '1.4.280', hostSetKey: 'a\nb' }
    expect(joinedFleetHostIds(last, { target: '1.4.280', hostSetKey: 'a\nb\nc' })).toEqual(['c'])
    expect(joinedFleetHostIds(last, { target: '1.4.280', hostSetKey: 'a' })).toEqual([])
    expect(joinedFleetHostIds(last, { target: '1.4.281', hostSetKey: 'a\nb\nc' })).toBeNull()
    expect(joinedFleetHostIds(null, { target: '1.4.280', hostSetKey: 'a' })).toBeNull()
  })
})
