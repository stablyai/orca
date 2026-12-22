// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

const { callHost, callEnvironment } = vi.hoisted(() => ({
  callHost: vi.fn(),
  callEnvironment: vi.fn()
}))

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callRuntimeResult: callHost,
  callEnvironmentEnvelope: callEnvironment
}))

import { webRuntimeState } from '../../runtime/client/web-runtime-session'
import { getStoredSettings, writeStoredSettings } from './web-preferences-store'
import { createWebSettingsApi } from './web-settings-api'

const hostFilter = { id: 'a', name: 'Host', query: 'is:open' }
const newFilter = { id: 'b', name: 'New', query: 'is:closed' }
const { settings } = createWebSettingsApi()

function pairing(pairingRevision: number): StoredWebRuntimeEnvironment {
  return {
    id: 'host',
    name: 'host',
    createdAt: 1,
    updatedAt: 1,
    pairingRevision,
    lastUsedAt: 1,
    runtimeId: 'runtime',
    preferredEndpointId: 'endpoint',
    endpoints: []
  }
}

beforeEach(() => {
  window.localStorage.clear()
  callHost.mockReset()
  callEnvironment.mockReset()
  webRuntimeState.githubSavedFiltersPairingKey = null
  webRuntimeState.activeEnvironment = pairing(1)
})

describe('paired web GitHub saved filters', () => {
  it('loads the host list and sends a new filter to the host', async () => {
    callHost.mockResolvedValueOnce({ settings: { githubSavedFilters: [hostFilter] } })
    expect((await settings.get!()).githubSavedFilters).toEqual([hostFilter])

    const githubSavedFilters = [hostFilter, newFilter]
    callEnvironment.mockResolvedValueOnce({
      ok: true,
      result: { settings: { githubSavedFilters } }
    })
    await settings.set!({ githubSavedFilters })

    expect(callEnvironment.mock.calls[0]?.slice(0, 3)).toEqual([
      'host',
      'settings.update',
      { githubSavedFilters }
    ])
    expect(getStoredSettings().githubSavedFilters).toEqual(githubSavedFilters)
  })

  it('reports a rejected write and keeps the host list', async () => {
    callHost.mockResolvedValueOnce({ settings: { githubSavedFilters: [hostFilter] } })
    await settings.get!()
    callEnvironment.mockRejectedValueOnce(new Error('offline'))
    await expect(settings.set!({ githubSavedFilters: [newFilter] })).rejects.toThrow('offline')
    expect(getStoredSettings().githubSavedFilters).toEqual([hostFilter])
  })

  it('keeps the browser list for an older host', async () => {
    callHost.mockResolvedValue({ settings: { compactWorktreeCards: true } })
    await settings.get!()
    await settings.set!({ githubSavedFilters: [newFilter] })
    await settings.set!({ compactWorktreeCards: true })
    expect(callEnvironment).not.toHaveBeenCalled()
    expect(getStoredSettings().githubSavedFilters).toEqual([newFilter])
  })

  it('ignores a list from a pairing it has not loaded', async () => {
    writeStoredSettings({ ...getStoredSettings(), githubSavedFilters: [newFilter] })
    callHost.mockResolvedValueOnce({ settings: { githubSavedFilters: [hostFilter] } })
    webRuntimeState.githubSavedFiltersPairingKey = JSON.stringify(['host', 1])
    webRuntimeState.activeEnvironment = pairing(2)
    await settings.set!({ compactWorktreeCards: true })
    expect(getStoredSettings().githubSavedFilters).toEqual([newFilter])
  })
})
