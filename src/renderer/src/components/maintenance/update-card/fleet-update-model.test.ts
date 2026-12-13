import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { classifyRemoteFleetMachine, fleetBehindKey, sortFleetRows } from './fleet-update-model'

const REMOTE_CONTROL = [REMOTE_SERVER_UPDATE_CAPABILITY]
const PINNED = [REMOTE_SERVER_UPDATE_CAPABILITY, REMOTE_SERVER_UPDATE_PINNED_CAPABILITY]

const entry = (
  environmentId: string,
  currentVersion: string | null,
  fields: Partial<RemoteServerUpdateEntry> = {}
): RemoteServerUpdateEntry => ({
  environmentId,
  name: environmentId,
  phase: 'available',
  currentVersion,
  targetVersion: null,
  progress: null,
  runtimeId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  support: { automatic: true, installMode: 'interactive', reason: 'available' },
  error: null,
  ...fields
})

const hostStatus = (
  capabilities: readonly string[],
  blockedReason?: 'access-revoked'
): RuntimeEnvironmentStatus => {
  const status = {
    ...createCompatibleRuntimeStatusResponse().result,
    capabilities: [...capabilities]
  }
  return {
    status,
    checkedAt: 1,
    snapshot: {
      environmentId: 'h',
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status,
      transport: 'ready',
      ...(blockedReason ? { verification: 'blocked', blockedReason } : { verification: 'verified' })
    }
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('classifyRemoteFleetMachine', () => {
  const TARGET = '1.4.280'
  const RUNNING = '1.4.276'

  it.each([
    ['pinned remote control', entry('h', '1.4.270'), PINNED, 'remote-auto'],
    ['remote control without a pin', entry('h', '1.4.270'), REMOTE_CONTROL, 'remote-after-restart'],
    ['SSH-managed', entry('h', '1.4.270', { managedOverSsh: true }), [], 'remote-after-restart'],
    ['no remote control', entry('h', '1.4.270', { phase: 'manual' }), [], 'remote-manual'],
    [
      'remote control without automatic support',
      entry('h', '1.4.270', {
        support: {
          automatic: false,
          installMode: 'interactive',
          reason: 'updates-disabled-by-policy'
        }
      }),
      REMOTE_CONTROL,
      'remote-manual'
    ],
    ['unknown version, manual', entry('h', null, { phase: 'manual' }), [], 'remote-manual'],
    ['unreachable', entry('h', null, { phase: 'offline' }), [], 'remote-offline'],
    ['at the target', entry('h', '1.4.280'), PINNED, null],
    ['newer than the target', entry('h', '1.4.281'), PINNED, null],
    ['not yet read', entry('h', null, { phase: 'checking' }), PINNED, null]
  ] as const)('%s', (_label, row, capabilities, expected) => {
    expect(classifyRemoteFleetMachine(row, hostStatus([...capabilities]), TARGET, RUNNING)).toBe(
      expected
    )
  })

  it('needs no pin once the target is the running version', () => {
    expect(
      classifyRemoteFleetMachine(
        entry('h', '1.4.270'),
        hostStatus(REMOTE_CONTROL),
        RUNNING,
        RUNNING
      )
    ).toBe('remote-auto')
  })

  it('shows a server whose pairing is refused as offline', () => {
    expect(
      classifyRemoteFleetMachine(
        entry('h', '1.4.270'),
        hostStatus(PINNED, 'access-revoked'),
        TARGET,
        RUNNING
      )
    ).toBe('remote-offline')
  })

  it('omits servers on another prerelease channel, but moves prereleases to stable', () => {
    const at = (current: string, target: string) =>
      classifyRemoteFleetMachine(entry('h', current), hostStatus(PINNED), target, RUNNING)
    expect(at('1.4.270', '1.4.281-rc.1')).toBeNull()
    expect(at('1.4.281-rc.0', '1.4.281-rc.1')).toBe('remote-auto')
    expect(at('1.4.279-rc.2', '1.4.280')).toBe('remote-auto')
  })
})

describe('fleetBehindKey', () => {
  const entries = new Map(
    [
      entry('auto', '1.4.270'),
      entry('manual', '1.4.270', { phase: 'manual' }),
      entry('offline', null, { phase: 'offline' }),
      entry('current', '1.4.280')
    ].map((row) => [row.environmentId, row])
  )
  const statuses: RuntimeStatuses = new Map([['auto', hostStatus(PINNED)]])

  it('lists behind servers in catalog order, skipping offline and current ones', () => {
    expect(fleetBehindKey(entries, statuses, '1.4.280', '1.4.276')).toBe('auto\nmanual')
    expect(fleetBehindKey(entries, statuses, null, null)).toBe('')
  })

  it('is empty in a paired web window', () => {
    vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
    expect(fleetBehindKey(entries, statuses, '1.4.280', '1.4.276')).toBe('')
  })
})

describe('sortFleetRows', () => {
  it('keeps this machine first, then failed, manual, chat-stopping, and the rest in order', () => {
    const rows = [
      { id: 'idle', kind: 'remote-auto', phase: 'behind', stoppingChats: 0 },
      { id: 'chats', kind: 'remote-auto', phase: 'behind', stoppingChats: 2 },
      { id: 'manual', kind: 'remote-manual', phase: 'behind', stoppingChats: 0 },
      { id: 'local', kind: 'local', phase: 'ready', stoppingChats: 0 },
      { id: 'later', kind: 'remote-after-restart', phase: 'behind', stoppingChats: 0 },
      { id: 'failed', kind: 'remote-auto', phase: 'failed', stoppingChats: 3 }
    ] as const
    expect(sortFleetRows(rows).map((row) => row.id)).toEqual([
      'local',
      'failed',
      'manual',
      'chats',
      'idle',
      'later'
    ])
  })
})
