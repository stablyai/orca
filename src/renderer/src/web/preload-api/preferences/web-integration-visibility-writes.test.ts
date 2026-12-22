// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as ChatSettings from './web-native-chat-settings'
import type * as RuntimeSession from '../../runtime/client/web-runtime-session'
import { createWebSettingsApi } from './web-settings-api'
import { getStoredSettings, writeStoredSettings } from './web-preferences-store'

const { pairedCall, activeEnvironment } = vi.hoisted(() => ({
  pairedCall: vi.fn(),
  activeEnvironment: vi.fn(() => ({ id: 'host' }))
}))
vi.mock('./web-native-chat-settings', async (importOriginal) => ({
  ...(await importOriginal<typeof ChatSettings>()),
  call: pairedCall
}))
vi.mock('../../runtime/client/web-runtime-session', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeSession>()),
  requireActiveEnvironmentOrNull: activeEnvironment
}))

afterEach(() => {
  pairedCall.mockReset()
  window.localStorage.clear()
})

function setup() {
  writeStoredSettings({
    ...getStoredSettings(),
    jiraIntegrationVisible: true,
    linearIntegrationVisible: false
  })
  return createWebSettingsApi().settings
}

it('waits for host acknowledgement and ignores unrelated visibility values in the host reply', async () => {
  const settings = setup()
  let accept!: (value: unknown) => void
  pairedCall.mockReturnValue(
    new Promise((resolve) => {
      accept = resolve
    })
  )
  const pending = settings.set!({ jiraIntegrationVisible: false })
  expect(getStoredSettings().jiraIntegrationVisible).toBe(true)
  await vi.waitFor(() => expect(pairedCall).toHaveBeenCalled())
  accept({ settings: { jiraIntegrationVisible: false, linearIntegrationVisible: true } })
  await expect(pending).resolves.toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: false
  })
  expect(getStoredSettings()).toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: false
  })
})

it('rejects a failed host write without persisting the toggle', async () => {
  const settings = setup()
  pairedCall.mockRejectedValue(new Error('disconnected'))
  await expect(settings.set!({ jiraIntegrationVisible: false })).rejects.toThrow('disconnected')
  expect(getStoredSettings().jiraIntegrationVisible).toBe(true)
})

it.each([{ settings: {} }, { settings: { jiraIntegrationVisible: true } }])(
  'rejects an absent or mismatched visibility acknowledgement',
  async (reply) => {
    const settings = setup()
    pairedCall.mockResolvedValue(reply)
    await expect(settings.set!({ jiraIntegrationVisible: false })).rejects.toThrow(
      'Host did not acknowledge jiraIntegrationVisible'
    )
    expect(getStoredSettings().jiraIntegrationVisible).toBe(true)
  }
)
