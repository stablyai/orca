import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { orcadUpdateConsent } from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import {
  countServerUpdates,
  getServerBulkActionCopy,
  getServerStatusHeadline
} from './server-restart-copy'

function makeEntry(overrides: Partial<RemoteServerUpdateEntry>): RemoteServerUpdateEntry {
  return {
    environmentId: 'env-1',
    name: 'host-1',
    phase: 'current',
    currentVersion: '1.4.276',
    targetVersion: '1.4.276',
    clientVersion: '1.4.276',
    progress: null,
    runtimeId: 'rt-1',
    liveTabCount: 0,
    liveLeafCount: 0,
    support: null,
    error: null,
    ...overrides
  }
}

describe('countServerUpdates and getServerStatusHeadline', () => {
  it.each(['counted', 'uncounted', 'legacy-chats'] as const)(
    'counts %s live-terminal updateAnyway holds as deferred instead of falsely up to date',
    (variant) => {
      const entries: RemoteServerUpdateEntry[] = [
        makeEntry({
          environmentId: 'env-held',
          name: 'held-host',
          phase: 'available',
          targetVersion: '1.4.281',
          managedOverSsh: true,
          updateAnyway: orcadUpdateConsent('1.4.276', variant)
        }),
        makeEntry({ environmentId: 'env-ok-1', name: 'ok-1', phase: 'current' }),
        makeEntry({ environmentId: 'env-ok-2', name: 'ok-2', phase: 'current' })
      ]

      const counts = countServerUpdates(entries)
      expect(counts.deferred).toBe(1)
      expect(counts.available).toBe(0)
      expect(counts.current).toBe(2)
      expect(counts.eligible).toEqual([])

      const headline = getServerStatusHeadline(counts, false, false, translate)
      expect(headline).toEqual({
        text: '1 server update deferred',
        narrowText: '1 deferred',
        tone: 'warning',
        leadKey: 'deferred'
      })
    }
  )

  it('keeps live-terminal updateAnyway hosts excluded from bulk eligibility while counting ready hosts', () => {
    const entries: RemoteServerUpdateEntry[] = [
      makeEntry({
        environmentId: 'env-ready-1',
        name: 'build-1',
        phase: 'available',
        targetVersion: '1.4.281'
      }),
      makeEntry({
        environmentId: 'env-ready-2',
        name: 'build-2',
        phase: 'available',
        targetVersion: '1.4.281'
      }),
      makeEntry({
        environmentId: 'env-held',
        name: 'held-host',
        phase: 'available',
        targetVersion: '1.4.281',
        managedOverSsh: true,
        updateAnyway: orcadUpdateConsent('1.4.276', 'counted')
      }),
      makeEntry({
        environmentId: 'env-chat',
        name: 'chat-host',
        phase: 'available',
        targetVersion: '1.4.281',
        managedOverSsh: true,
        error: 'Active chat'
      }),
      makeEntry({ environmentId: 'env-manual', name: 'manual-host', phase: 'manual' })
    ]

    const counts = countServerUpdates(entries)
    expect(counts.available).toBe(2)
    expect(counts.deferred).toBe(2)
    expect(counts.manual).toBe(1)
    expect(counts.eligible.map((entry) => entry.environmentId)).toEqual([
      'env-ready-1',
      'env-ready-2',
      'env-chat'
    ])

    const bulk = getServerBulkActionCopy(counts.eligible, entries.length, translate)
    expect(bulk.full).toBe('Update 3')
    expect(bulk.armedLabel).toBe('Restart 3?')
  })
})
