import { beforeEach, describe, expect, it } from 'vitest'
import {
  handleMock,
  store,
  settingsInvokeEvent,
  confirmBrowserPasswordOwnerMock,
  sanitizeDirectoryMock
} from './testing/settings-ipc-test-fixture'
import { registerSettingsHandlers } from './settings'

describe('a Command change in Settings → Agents', () => {
  beforeEach(() => {
    handleMock.mockClear()
    store.getSettings.mockReset().mockReturnValue({ agentCmdOverrides: { claude: 'cc' } })
    store.updateSettings.mockReset()
    store.updateSettingsAndFlush.mockReset()
    confirmBrowserPasswordOwnerMock.mockReset().mockResolvedValue(true)
    sanitizeDirectoryMock.mockReset().mockResolvedValue('')
  })

  it('is acknowledged only once it is on disk, so a reset cannot be retried before it lands', async () => {
    const flushed = Promise.withResolvers<void>()
    store.updateSettingsAndFlush.mockImplementation(async (updates) => {
      await flushed.promise
      const next = { ...store.getSettings(), ...updates }
      store.getSettings.mockReturnValue(next)
      return next
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the settings methods supplied by this fixture are used.
    registerSettingsHandlers(store as never)
    const handler = handleMock.mock.calls.find(([channel]) => channel === 'settings:set')?.[1]
    let acknowledged = false
    const reset = Promise.resolve(handler(settingsInvokeEvent, { agentCmdOverrides: {} })).then(
      (settings) => {
        acknowledged = true
        return settings
      }
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.updateSettings).not.toHaveBeenCalled()
    expect(acknowledged).toBe(false)
    flushed.resolve()
    expect(await reset).toMatchObject({ agentCmdOverrides: {} })
    expect(store.updateSettingsAndFlush).toHaveBeenCalledOnce()
  })
})
