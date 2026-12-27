// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as ChatSettings from './web-native-chat-settings'
import type * as RuntimeCalls from '../../runtime/client/web-runtime-calls'
import type * as RuntimeSession from '../../runtime/client/web-runtime-session'
import { createWebSettingsApi } from './web-settings-api'
import { getStoredSettings, writeStoredSettings } from './web-preferences-store'
import { SETTINGS_STORAGE_KEY } from '../web-storage'

const { pairedCall, runtimeGet, activeEnvironment } = vi.hoisted(() => ({
  pairedCall: vi.fn(),
  runtimeGet: vi.fn(),
  activeEnvironment: vi.fn<() => { id: string; pairingRevision: number } | null>(() => ({
    id: 'host',
    pairingRevision: 1
  }))
}))
vi.mock('./web-native-chat-settings', async (importOriginal) => ({
  ...(await importOriginal<typeof ChatSettings>()),
  call: pairedCall
}))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeCalls>()),
  callRuntimeResult: runtimeGet
}))
vi.mock('../../runtime/client/web-runtime-session', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeSession>()),
  requireActiveEnvironmentOrNull: activeEnvironment
}))

afterEach(() => {
  pairedCall.mockReset()
  runtimeGet.mockReset()
  activeEnvironment.mockReturnValue({ id: 'host', pairingRevision: 1 })
  window.localStorage.clear()
})

function setup() {
  writeStoredSettings({
    ...getStoredSettings(),
    jiraIntegrationVisible: true,
    linearIntegrationVisible: false,
    defaultTaskSource: 'linear',
    visibleTaskProviders: ['linear']
  })
  return createWebSettingsApi().settings
}

it('keeps the newest successful write per provider when replies arrive out of order', async () => {
  const settings = setup()
  let accept!: (value: unknown) => void
  pairedCall.mockReturnValueOnce(
    new Promise((resolve) => {
      accept = resolve
    })
  )
  const older = settings.set!({ jiraIntegrationVisible: false, linearIntegrationVisible: true })
  await vi.waitFor(() => expect(pairedCall).toHaveBeenCalled())
  pairedCall.mockResolvedValueOnce({ settings: { jiraIntegrationVisible: true } })
  await settings.set!({ jiraIntegrationVisible: true })
  accept({ settings: { jiraIntegrationVisible: false, linearIntegrationVisible: true } })
  await older
  expect(getStoredSettings()).toMatchObject({
    jiraIntegrationVisible: true,
    linearIntegrationVisible: true
  })
})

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
  accept({
    settings: {
      jiraIntegrationVisible: false,
      linearIntegrationVisible: true,
      defaultTaskSource: 'github',
      visibleTaskProviders: ['github', 'jira', 'linear']
    }
  })
  await expect(pending).resolves.toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: false,
    defaultTaskSource: 'linear',
    visibleTaskProviders: ['linear']
  })
  expect(getStoredSettings()).toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: false,
    defaultTaskSource: 'linear',
    visibleTaskProviders: ['linear']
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

it('reconciles visibility on a later host read after losing the write acknowledgement', async () => {
  const settings = setup()
  pairedCall.mockRejectedValue(new Error('lost reply'))
  await expect(settings.set!({ jiraIntegrationVisible: false })).rejects.toThrow('lost reply')
  expect(settings.getSync!()?.jiraIntegrationVisible).toBe(true)

  runtimeGet.mockResolvedValue({
    settings: {
      jiraIntegrationVisible: false,
      linearIntegrationVisible: true,
      defaultTaskSource: 'github',
      visibleTaskProviders: ['github', 'jira', 'linear']
    }
  })
  await expect(settings.get!()).resolves.toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: true,
    defaultTaskSource: 'linear',
    visibleTaskProviders: ['linear']
  })
  expect(settings.getSync!()).toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: true,
    defaultTaskSource: 'linear',
    visibleTaskProviders: ['linear']
  })
})

it.each([
  { id: 'other-host', pairingRevision: 1 },
  { id: 'host', pairingRevision: 2 }
])(
  'does not persist an acknowledgement after the active pairing changes to %j',
  async (pairing) => {
    const settings = setup()
    let accept!: (reply: unknown) => void
    let sent!: () => void
    const dispatched = new Promise<void>((resolve) => {
      sent = resolve
    })
    pairedCall.mockImplementation(
      () =>
        new Promise((resolve) => {
          accept = resolve
          sent()
        })
    )
    const pending = settings.set!({ jiraIntegrationVisible: false })
    await dispatched
    activeEnvironment.mockReturnValue(pairing)
    runtimeGet.mockResolvedValue({
      settings: { jiraIntegrationVisible: true, linearIntegrationVisible: true }
    })
    await settings.get!()
    const rejection = expect(pending).rejects.toThrow('The paired Orca server changed')
    accept({ settings: { jiraIntegrationVisible: false, linearIntegrationVisible: false } })
    await rejection
    expect(settings.getSync!()).toMatchObject({
      jiraIntegrationVisible: true,
      linearIntegrationVisible: true
    })
  }
)

it('does not apply a stale host read after switching the active pairing', async () => {
  const settings = setup()
  let accept!: (reply: unknown) => void
  runtimeGet.mockReturnValueOnce(
    new Promise((resolve) => {
      accept = resolve
    })
  )
  const pending = settings.get!()
  activeEnvironment.mockReturnValue({ id: 'other-host', pairingRevision: 1 })
  runtimeGet.mockResolvedValueOnce({
    settings: { jiraIntegrationVisible: false, linearIntegrationVisible: true }
  })
  await settings.get!()
  accept({ settings: { jiraIntegrationVisible: true, linearIntegrationVisible: false } })
  await expect(pending).resolves.toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: true
  })
  expect(settings.getSync!()).toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: true
  })
})

it.each([
  {
    updates: { jiraIntegrationVisible: false },
    reply: { jiraIntegrationVisible: true, linearIntegrationVisible: true }
  },
  {
    updates: { linearIntegrationVisible: true },
    reply: { jiraIntegrationVisible: false, linearIntegrationVisible: false }
  }
])(
  'reconciles unaffected visibility during an acknowledged write: %j',
  async ({ updates, reply }) => {
    const settings = setup()
    let accept!: (reply: unknown) => void
    runtimeGet.mockReturnValueOnce(
      new Promise((resolve) => {
        accept = resolve
      })
    )
    const pendingRead = settings.get!()
    pairedCall.mockResolvedValue({ settings: updates })
    await settings.set!(updates)
    accept({ settings: reply })
    await expect(pendingRead).resolves.toMatchObject({
      jiraIntegrationVisible: false,
      linearIntegrationVisible: true
    })
    expect(settings.getSync!()).toMatchObject({
      jiraIntegrationVisible: false,
      linearIntegrationVisible: true
    })
  }
)

it('defaults missing host visibility to visible without changing unpaired persistence', async () => {
  const settings = setup()
  runtimeGet.mockResolvedValue({ settings: {} })
  await expect(settings.get!()).resolves.toMatchObject({
    jiraIntegrationVisible: true,
    linearIntegrationVisible: true
  })
  activeEnvironment.mockReturnValue(null)
  await settings.set!({ jiraIntegrationVisible: false })
  await expect(settings.get!()).resolves.toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: true
  })
})

it('keeps the newer same-pairing read when an older reply arrives later', async () => {
  const settings = setup()
  let accept!: (reply: unknown) => void
  runtimeGet.mockReturnValueOnce(
    new Promise((resolve) => {
      accept = resolve
    })
  )
  const older = settings.get!()
  runtimeGet.mockResolvedValueOnce({
    settings: { jiraIntegrationVisible: false, linearIntegrationVisible: true }
  })
  await settings.get!()
  accept({ settings: { jiraIntegrationVisible: true, linearIntegrationVisible: false } })
  await expect(older).resolves.toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: true
  })
  expect(settings.getSync!()).toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: true
  })
})

it('can reconcile an older read when the newer read fails', async () => {
  const settings = setup()
  let accept!: (reply: unknown) => void
  runtimeGet.mockReturnValueOnce(
    new Promise((resolve) => {
      accept = resolve
    })
  )
  const older = settings.get!()
  runtimeGet.mockRejectedValueOnce(new Error('disconnected'))
  await settings.get!()
  accept({ settings: { jiraIntegrationVisible: false, linearIntegrationVisible: true } })
  await expect(older).resolves.toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: true
  })
  expect(settings.getSync!()).toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: true
  })
})

it('can reconcile an older read when saving the newer read fails', async () => {
  const settings = setup()
  let accept!: (reply: unknown) => void
  runtimeGet.mockReturnValueOnce(
    new Promise((resolve) => {
      accept = resolve
    })
  )
  const older = settings.get!()
  const setItem = window.localStorage.setItem.bind(window.localStorage)
  const setItemSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation((key, value) => {
    if (key === SETTINGS_STORAGE_KEY && JSON.parse(value).jiraIntegrationVisible === false) {
      throw new DOMException('Storage is full', 'QuotaExceededError')
    }
    setItem(key, value)
  })
  try {
    runtimeGet.mockResolvedValueOnce({
      settings: { jiraIntegrationVisible: false, linearIntegrationVisible: true }
    })
    await expect(settings.get!()).resolves.toMatchObject({
      jiraIntegrationVisible: true,
      linearIntegrationVisible: false
    })
  } finally {
    setItemSpy.mockRestore()
  }
  accept({ settings: { jiraIntegrationVisible: false, linearIntegrationVisible: false } })
  await expect(older).resolves.toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: false
  })
  expect(settings.getSync!()).toMatchObject({
    jiraIntegrationVisible: false,
    linearIntegrationVisible: false
  })
})
