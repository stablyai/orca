import { describe, expect, it } from 'vitest'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-entry'
import { getRuntimeServerProblemLine } from './runtime-server-row-meta'
import { getRuntimeServerStatusIndicator } from './runtime-server-row-presentation'

const t = (_key: string, fallback: string): string => fallback

function manualEntry(managedOverSsh: boolean): RemoteServerUpdateEntry {
  return {
    environmentId: 'env',
    name: 'Build box',
    phase: 'manual',
    currentVersion: '1.0.0',
    targetVersion: null,
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: null,
    error: null,
    managedOverSsh
  }
}

function problemLine(remoteUpdate: RemoteServerUpdateEntry, managedUpdateAvailable = false) {
  return getRuntimeServerProblemLine(
    {
      environment: { lastUsedAt: null },
      row: {
        accessRevoked: false,
        serverReplaced: false,
        problem: null,
        probeFailed: false,
        compatibilityBlocked: false
      },
      remoteUpdate,
      managedStatusError: null,
      managedSummary: null,
      managedUpdateAvailable,
      address: null
    },
    t
  )
}

describe('managed server update status', () => {
  it('leaves the row meta to the managed host’s available update instead of a manual-update hint', () => {
    expect(problemLine(manualEntry(true), true)).toBeNull()
  })

  it('keeps the hint on an outdated managed host until it reports an update', () => {
    expect(problemLine(manualEntry(true), false)?.text).toBe('Update Orca on the server host')
  })

  it('still tells other hosts without an updater to update on the host', () => {
    expect(problemLine(manualEntry(false))?.text).toBe('Update Orca on the server host')
  })

  it('shows a busy row while a managed update from the menu runs', () => {
    const base = {
      connectionState: 'connected' as const,
      accessRevoked: false,
      compatibilityBlocked: false,
      probeFailed: false,
      connecting: false,
      disconnecting: false,
      remoteUpdate: manualEntry(true)
    }
    expect(getRuntimeServerStatusIndicator({ ...base, managedUpdating: true }, t)).toEqual({
      label: 'Updating…',
      tone: 'muted',
      busy: true
    })
    expect(getRuntimeServerStatusIndicator(base, t).busy).toBeFalsy()
  })
})
