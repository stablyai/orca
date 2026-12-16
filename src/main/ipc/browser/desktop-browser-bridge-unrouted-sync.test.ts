import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

const { targets, settings, sharedControlMap } = vi.hoisted(() => {
  const targets: SshTarget[] = []
  const settings: { current: Partial<GlobalSettings> } = { current: {} }
  const sharedControlMap = new Map<
    string,
    {
      connection: {
        isReady: () => boolean
        socketGeneration: { peek: () => number }
        request: ReturnType<typeof vi.fn>
      }
    }
  >()
  return { targets, settings, sharedControlMap }
})

vi.mock('../../ssh/targets/ssh-target-registry', () => ({
  getSshTargetRegistryStore: () => ({
    getOrcadRuntimeClaims: () => ({ listTargets: () => targets })
  })
}))
vi.mock('../ssh/ssh-ipc-context', () => ({
  persistedStore: { getSettings: () => settings.current }
}))
vi.mock('../runtime-environments/connections/runtime-environment-connection-caches', () => ({
  sharedControlConnections: sharedControlMap
}))
vi.mock('../../browser/browser-team-policy', () => ({ isTeamBrowserUseBlocked: () => false }))
vi.mock('../runtime-environments/connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))

import {
  clearDesktopBrowserBridgeUnroutedStatusCache,
  syncDesktopBrowserBridgeUnroutedStatuses
} from './desktop-browser-bridge-unrouted-sync'

const host = (id: string, extra: Partial<SshTarget> = {}): SshTarget => ({
  id,
  label: id,
  host: `${id}.example`,
  port: 22,
  username: 'dev',
  orcadFence: { environmentId: `env-${id}` },
  ...extra
})

const connected = {
  getState: (targetId: string) => ({
    targetId,
    status: 'connected' as const,
    error: null,
    reconnectAttempt: 0
  })
}

beforeEach(() => {
  targets.length = 0
  settings.current = {}
  sharedControlMap.clear()
  clearDesktopBrowserBridgeUnroutedStatusCache()
})
afterEach(() => clearDesktopBrowserBridgeUnroutedStatusCache())

describe('syncDesktopBrowserBridgeUnroutedStatuses', () => {
  it('sends zero RPCs on default routed hosts, deduplicates unchanged states, clears on restore/permission-off, and re-declares on reconnect', () => {
    targets.push(host('a'))
    let gen = 1
    const request = vi.fn(async () => ({ ok: true, result: { recorded: true } }))
    sharedControlMap.set('env-a', {
      connection: { isReady: () => true, socketGeneration: { peek: () => gen }, request }
    })

    syncDesktopBrowserBridgeUnroutedStatuses(connected)
    expect(request).not.toHaveBeenCalled()

    settings.current = { browserSshWorkspaceRoutingEnabled: false }
    syncDesktopBrowserBridgeUnroutedStatuses(connected)
    syncDesktopBrowserBridgeUnroutedStatuses(connected)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenLastCalledWith(
      DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD,
      { reason: 'global' },
      10_000
    )

    gen = 2
    syncDesktopBrowserBridgeUnroutedStatuses(connected, 'env-a')
    expect(request).toHaveBeenCalledTimes(2)

    targets[0] = host('a', { allowRemoteCliControl: false })
    syncDesktopBrowserBridgeUnroutedStatuses(connected)
    expect(request).toHaveBeenLastCalledWith(
      DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD,
      { reason: null },
      10_000
    )

    targets[0] = host('a', { allowRemoteCliControl: true })
    settings.current = {
      browserSshWorkspaceRoutingEnabled: true,
      browserSshWorkspaceRoutingDisabledTargetIds: ['a']
    }
    syncDesktopBrowserBridgeUnroutedStatuses(connected)
    expect(request).toHaveBeenLastCalledWith(
      DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD,
      { reason: 'host' },
      10_000
    )

    settings.current = { browserSshWorkspaceRoutingEnabled: true }
    syncDesktopBrowserBridgeUnroutedStatuses(connected)
    expect(request).toHaveBeenLastCalledWith(
      DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD,
      { reason: null },
      10_000
    )

    // Subsequent reconnect while routed sends 0 redundant clear RPCs.
    const callsBeforeReconnect = request.mock.calls.length
    gen = 3
    syncDesktopBrowserBridgeUnroutedStatuses(connected, 'env-a')
    expect(request).toHaveBeenCalledTimes(callsBeforeReconnect)
  })
})
