// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

const callRuntimeResultMock =
  vi.fn<(method: string, params?: unknown, timeoutMs?: number) => Promise<unknown>>()
const callEnvironmentEnvelopeMock =
  vi.fn<
    (
      environmentId: string,
      method: string,
      params?: unknown,
      timeoutMs?: number,
      expectedRevision?: number
    ) => Promise<RuntimeRpcResponse<unknown>>
  >()

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callRuntimeResult: (...args: [string, unknown?, number?]) => callRuntimeResultMock(...args),
  callEnvironmentEnvelope: (...args: [string, string, unknown?, number?, number?]) =>
    callEnvironmentEnvelopeMock(...args)
}))

import { webRuntimeState } from '../../runtime/client/web-runtime-session'
import { createWebSettingsApi } from './web-settings-api'
import { getStoredSettings, writeStoredSettings } from './web-preferences-store'

function makeEnv(id: string, createdAt: number): StoredWebRuntimeEnvironment {
  return {
    id,
    name: id,
    createdAt,
    updatedAt: createdAt,
    pairingRevision: createdAt,
    lastUsedAt: createdAt,
    runtimeId: `rt-${id}`,
    preferredEndpointId: `ep-${id}`,
    endpoints: [
      {
        id: `ep-${id}`,
        kind: 'websocket',
        label: 'Local',
        endpoint: `ws://127.0.0.1:${6800 + createdAt}`,
        deviceToken: `tok-${id}`,
        publicKeyB64: 'AAAA'
      }
    ]
  }
}

describe('paired web workspace directory settings sync', () => {
  afterEach(() => {
    window.localStorage.clear()
    webRuntimeState.activeEnvironment = null
    webRuntimeState.compactWorktreeCardHoverPairingKey = null
    callRuntimeResultMock.mockReset()
    callEnvironmentEnvelopeMock.mockReset()
  })

  it('does not send hover support from a previous pairing of the same host', async () => {
    webRuntimeState.activeEnvironment = makeEnv('env-a', 1)
    callRuntimeResultMock.mockResolvedValueOnce({ settings: { compactWorktreeCardHover: true } })
    const api = createWebSettingsApi()
    await api.settings.get!()
    expect(webRuntimeState.compactWorktreeCardHoverPairingKey).toBeTruthy()
    webRuntimeState.activeEnvironment = makeEnv('env-a', 2)
    await api.settings.set!({ compactWorktreeCardHover: false })
    expect(callEnvironmentEnvelopeMock).not.toHaveBeenCalled()
  })

  it('surfaces failed workspaceDir/nestWorkspaces writes without pre-committing them locally', async () => {
    webRuntimeState.activeEnvironment = makeEnv('env-a', 1)
    writeStoredSettings({
      ...getStoredSettings(),
      workspaceDir: '/srv/original',
      nestWorkspaces: true
    })
    callEnvironmentEnvelopeMock.mockResolvedValue({
      id: 'req-1',
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: 'Host does not support workspaceDir' }
    })

    const api = createWebSettingsApi()
    await expect(
      api.settings.set!({ workspaceDir: '/srv/rejected', nestWorkspaces: false })
    ).rejects.toThrow('Host does not support workspaceDir')

    expect(getStoredSettings().workspaceDir).toBe('/srv/original')
    expect(getStoredSettings().nestWorkspaces).toBe(true)
  })

  it('discards stale workspaceDir/nestWorkspaces replies when active pairing changes mid-flight', async () => {
    const envA = makeEnv('env-a', 1)
    const envB = makeEnv('env-b', 2)
    webRuntimeState.activeEnvironment = envA
    writeStoredSettings({
      ...getStoredSettings(),
      compactWorktreeCardHover: true,
      workspaceDir: '/srv/host-b',
      nestWorkspaces: false
    })

    let resolveGet!: (value: { settings: Partial<GlobalSettings> }) => void
    callRuntimeResultMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveGet = resolve
        })
    )
    const api = createWebSettingsApi()
    const pendingGet = api.settings.get!()
    webRuntimeState.activeEnvironment = envB
    resolveGet({ settings: { workspaceDir: '/srv/host-a', nestWorkspaces: true } })
    await pendingGet

    expect(getStoredSettings().workspaceDir).toBe('/srv/host-b')
    expect(getStoredSettings().nestWorkspaces).toBe(false)

    let resolveUpdate!: (value: RuntimeRpcResponse<{ settings: Partial<GlobalSettings> }>) => void
    webRuntimeState.activeEnvironment = envA
    callEnvironmentEnvelopeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve
        })
    )
    const pendingSet = api.settings.set!({ workspaceDir: '/srv/host-a-next', nestWorkspaces: true })
    await Promise.resolve()
    webRuntimeState.activeEnvironment = envB
    resolveUpdate({
      id: 'req-2',
      ok: true,
      result: {
        settings: {
          compactWorktreeCardHover: false,
          workspaceDir: '/srv/host-a-next',
          nestWorkspaces: true
        }
      },
      _meta: { runtimeId: 'rt-env-a' }
    })
    await pendingSet
    expect(getStoredSettings().compactWorktreeCardHover).toBe(true)

    expect(getStoredSettings().workspaceDir).toBe('/srv/host-b')
    expect(getStoredSettings().nestWorkspaces).toBe(false)
  })

  it('preserves empty workspaceDir returned from the paired host', async () => {
    webRuntimeState.activeEnvironment = makeEnv('env-a', 1)
    writeStoredSettings({
      ...getStoredSettings(),
      workspaceDir: '/srv/non-empty'
    })
    callRuntimeResultMock.mockResolvedValue({
      settings: { workspaceDir: '', nestWorkspaces: false }
    })

    const api = createWebSettingsApi()
    const loaded = await api.settings.get!()
    expect(loaded.workspaceDir).toBe('')
    expect(getStoredSettings().workspaceDir).toBe('')
  })
})
