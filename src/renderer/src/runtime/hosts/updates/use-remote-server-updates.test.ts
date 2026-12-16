import { expect, it } from 'vitest'
import type { RuntimeHostBlockedReason } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  checkingRemoteServerUpdateEntry,
  type RemoteServerUpdatePhase
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import {
  refusedRemoteServerUpdateIds,
  withoutRefusedRemoteServerUpdates
} from './use-remote-server-updates'

const blocked = (blockedReason: RuntimeHostBlockedReason) => ({
  status: null,
  checkedAt: 0,
  snapshot: {
    environmentId: '',
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 0,
    status: null,
    verification: 'blocked' as const,
    blockedReason,
    transport: 'ready' as const
  }
})

it('withdraws Update and Retry from a revoked or replaced server, and only from those', () => {
  const entry = (id: string, phase: RemoteServerUpdatePhase) =>
    [
      id,
      {
        ...checkingRemoteServerUpdateEntry(publicRuntimeEnvironment({ id })),
        phase,
        currentVersion: '1.4.270',
        targetVersion: '1.4.276',
        error: phase === 'failed' ? 'Download failed' : null
      }
    ] as const
  const entries = new Map([
    entry('revoked', 'failed'),
    entry('replaced', 'available'),
    entry('revoked-current', 'current'),
    entry('too-old', 'available'),
    entry('paired', 'failed'),
    entry('revoked-mid-update', 'downloading')
  ])
  const statuses = new Map([
    ['revoked', blocked('access-revoked')],
    ['replaced', blocked('server-replaced')],
    ['revoked-current', blocked('access-revoked')],
    ['too-old', blocked('incompatible')],
    ['revoked-mid-update', blocked('access-revoked')]
  ])

  const shown = withoutRefusedRemoteServerUpdates(
    entries,
    refusedRemoteServerUpdateIds(entries, statuses)
  )

  expect([...shown.values()].map(({ environmentId, phase }) => [environmentId, phase])).toEqual([
    ['revoked', 'offline'],
    ['replaced', 'offline'],
    ['revoked-current', 'offline'],
    ['too-old', 'available'],
    ['paired', 'failed'],
    ['revoked-mid-update', 'downloading']
  ])
  expect(shown.get('revoked')).toMatchObject({ error: null, targetVersion: null })
})
