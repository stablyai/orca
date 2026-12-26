import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY } from '#shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { PairedRuntimeConnection } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import {
  NO_SHARED_HOSTS,
  setSharedHosts,
  type SharedHost
} from '#shared/remote-runtime/pairing/shared-host-keys'
import { requestConnections } from './runtime-environment-connection-caches'
import {
  closeRemoteRuntimeRequestConnection,
  sendRemoteRuntimeConnectionRequest
} from './runtime-environment-request-connections'
import {
  desktopRequestClientCapabilities,
  desktopRuntimeClientCapabilities
} from './runtime-environment-shared-control-policy'

const SHARED_ID = 'shared-environment'
const WSL_ID = 'wsl:ubuntu'
const ordinaryHost = {} as SharedHost
const pairedConnection: PairedRuntimeConnection = {
  endpoint: 'ws://127.0.0.1:1',
  hostPublicKeyB64: 'pk',
  credential: { kind: 'token', deviceToken: 'tok' }
}

afterEach(() => {
  closeRemoteRuntimeRequestConnection(SHARED_ID)
  setSharedHosts(NO_SHARED_HOSTS)
})

describe('desktop runtime client capabilities', () => {
  it('advertises workspace sharing for a shared host', () => {
    setSharedHosts({
      host: (environmentId) => (environmentId === SHARED_ID ? ordinaryHost : null),
      environmentIds: () => [SHARED_ID],
      keptEnvironmentIds: () => [SHARED_ID],
      ready: () => Promise.resolve()
    })

    expect(desktopRuntimeClientCapabilities(SHARED_ID)).toEqual([
      ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      BOTS_SHARE_WORKSPACES_CAPABILITY
    ])
    expect(desktopRequestClientCapabilities(SHARED_ID)).toEqual([
      ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      BOTS_SHARE_WORKSPACES_CAPABILITY
    ])
  })

  it('keeps non-shared WSL request capabilities unchanged without idle-passive-control or workspace sharing', () => {
    const requestCapabilities = desktopRequestClientCapabilities(WSL_ID)
    expect(requestCapabilities).toBe(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES)
    expect(requestCapabilities).not.toContain(IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY)
    expect(requestCapabilities).not.toContain(BOTS_SHARE_WORKSPACES_CAPABILITY)

    expect(desktopRuntimeClientCapabilities(WSL_ID)).toEqual([
      ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY
    ])
  })

  it('closes and recreates the cached request connection when computed capabilities change', async () => {
    await expect(
      sendRemoteRuntimeConnectionRequest(
        SHARED_ID,
        pairedConnection,
        'workspaces.list',
        {},
        1_000,
        AbortSignal.abort()
      )
    ).rejects.toThrow()

    const first = requestConnections.get(SHARED_ID)
    expect(first).toBeDefined()
    expect(first?.capabilitiesKey).toBe(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES.join('\0'))
    const closeSpy = vi.spyOn(first!.connection, 'close')

    setSharedHosts({
      host: (environmentId) => (environmentId === SHARED_ID ? ordinaryHost : null),
      environmentIds: () => [SHARED_ID],
      keptEnvironmentIds: () => [SHARED_ID],
      ready: () => Promise.resolve()
    })

    await expect(
      sendRemoteRuntimeConnectionRequest(
        SHARED_ID,
        pairedConnection,
        'workspaces.list',
        {},
        1_000,
        AbortSignal.abort()
      )
    ).rejects.toThrow()

    const second = requestConnections.get(SHARED_ID)
    expect(closeSpy).toHaveBeenCalledTimes(1)
    expect(second?.connection).not.toBe(first?.connection)
    expect(second?.capabilitiesKey).toBe(
      [...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES, BOTS_SHARE_WORKSPACES_CAPABILITY].join('\0')
    )

    await expect(
      sendRemoteRuntimeConnectionRequest(
        SHARED_ID,
        pairedConnection,
        'workspaces.list',
        {},
        1_000,
        AbortSignal.abort()
      )
    ).rejects.toThrow()

    expect(requestConnections.get(SHARED_ID)?.connection).toBe(second?.connection)
  })
})
