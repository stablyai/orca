import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

type FakeSocket = {
  isReady: () => boolean
  socketGeneration: { peek: () => number }
  request: ReturnType<typeof vi.fn>
}

const { targets, settings, sharedControlMap } = vi.hoisted(() => {
  const s: {
    targets: SshTarget[]
    settings: { current: Partial<GlobalSettings> }
    sharedControlMap: Map<string, { connection: FakeSocket }>
  } = { targets: [], settings: { current: {} }, sharedControlMap: new Map() }
  return s
})
vi.mock('../../ssh/targets/ssh-target-registry', () => ({
  getSshTargetRegistryStore: () => ({
    getTopodRuntimeClaims: () => ({ listTargets: () => targets })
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
  topodFence: { environmentId: `env-${id}` },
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
  it('syncs unrouted status, deduplicates, handles reconnects, and recovers from timeouts/errors', async () => {
    targets.push(host('a'))
    let gen = 1
    type RpcReply =
      | { ok: true; result: { recorded: boolean } }
      | { ok: false; error: { code: string; message: string } }
    const request = vi.fn(async (): Promise<RpcReply> => ({ ok: true, result: { recorded: true } }))
    const sync = (env?: string): void => syncDesktopBrowserBridgeUnroutedStatuses(connected, env)
    const expectLast = (reason: string | null): void =>
      expect(request).toHaveBeenLastCalledWith(
        DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD,
        { reason },
        10_000
      )
    const fail = (code: string): RpcReply => ({ ok: false, error: { code, message: code } })
    sharedControlMap.set('env-a', {
      connection: { isReady: () => true, socketGeneration: { peek: () => gen }, request }
    })
    sync()
    expect(request).not.toHaveBeenCalled()
    settings.current = { browserSshWorkspaceRoutingEnabled: false }
    sync()
    sync()
    expect(request).toHaveBeenCalledTimes(1)
    expectLast('global')
    gen = 2
    sync('env-a')
    expect(request).toHaveBeenCalledTimes(2)
    targets[0] = host('a', { allowRemoteCliControl: false })
    sync()
    expectLast(null)
    // Timed-out first non-null report stays uncertain so turning routing back on still clears it.
    targets[0] = host('a', { allowRemoteCliControl: true })
    settings.current = { browserSshWorkspaceRoutingDisabledTargetIds: ['a'] }
    gen = 3
    request.mockRejectedValueOnce(new Error('timeout'))
    sync()
    await Promise.resolve()
    settings.current = { browserSshWorkspaceRoutingEnabled: true }
    sync()
    expectLast(null)
    // Timed-out clear or non-ok reply stays uncertain so subsequent syncs still send.
    settings.current = { browserSshWorkspaceRoutingEnabled: false }
    sync()
    await Promise.resolve()
    settings.current = { browserSshWorkspaceRoutingEnabled: true }
    request.mockRejectedValueOnce(new Error('timeout'))
    sync()
    await Promise.resolve()
    const callsAfterTimeout = request.mock.calls.length
    settings.current = { browserSshWorkspaceRoutingEnabled: false }
    request.mockResolvedValueOnce(fail('internal'))
    sync()
    await Promise.resolve()
    expect(request).toHaveBeenCalledTimes(callsAfterTimeout + 1)
    expectLast('global')
    sync()
    expect(request).toHaveBeenCalledTimes(callsAfterTimeout + 2)
    // method_not_found pauses sync on that socket generation; routed reconnect sends 0 RPCs.
    gen = 4
    request.mockResolvedValueOnce(fail('method_not_found'))
    sync()
    await Promise.resolve()
    const callsAfterUnsupported = request.mock.calls.length
    settings.current = { browserSshWorkspaceRoutingEnabled: true }
    sync()
    gen = 5
    sync('env-a')
    expect(request).toHaveBeenCalledTimes(callsAfterUnsupported)
  })
})
