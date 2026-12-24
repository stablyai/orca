import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { createTestStore } from '../testing/app-store-test-fixture'

afterEach(() => vi.unstubAllGlobals())

it('acknowledges hold-to-quit locally without sending a new field to an older selected host', async () => {
  const current = { ...getDefaultSettings('/tmp'), activeRuntimeEnvironmentId: 'older-host' }
  const acknowledged = { ...current, holdQuitWhileAgentsWork: 'always' as const }
  let resolve: (value: typeof acknowledged) => void = () => {}
  const response = new Promise<typeof acknowledged>((done) => {
    resolve = done
  })
  const settingsSet = vi.fn().mockReturnValue(response)
  const remoteCall = vi.fn(() => {
    throw new Error('Unknown strict remote setting')
  })
  const remoteStatus = vi.fn()
  vi.stubGlobal('window', {
    api: {
      settings: { set: settingsSet },
      runtimeEnvironments: { call: remoteCall, getStatus: remoteStatus }
    }
  })
  const store = createTestStore()
  store.setState({ settings: current })
  const pending = store.getState().updateSettingsOrThrow({ holdQuitWhileAgentsWork: 'always' })
  expect(store.getState().settings?.holdQuitWhileAgentsWork).toBe('off')
  resolve(acknowledged)
  await pending
  expect(settingsSet).toHaveBeenCalledWith({ holdQuitWhileAgentsWork: 'always' })
  expect(store.getState().settings?.holdQuitWhileAgentsWork).toBe('always')
  expect(remoteCall).not.toHaveBeenCalled()
  expect(remoteStatus).not.toHaveBeenCalled()
})
