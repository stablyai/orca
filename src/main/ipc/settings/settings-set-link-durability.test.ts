import { describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import {
  deferred,
  fixture
} from '../../persistence/loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { handleSettingsSet, readCommittedSettings } from './settings-set-handler'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false },
  nativeTheme: {},
  safeStorage: { isEncryptionAvailable: () => false }
}))
// Side effects (menus, proxies, telemetry) are not part of the write's durability.
vi.mock('./settings-update-side-effects', () => ({ applySettingsUpdateSideEffects: vi.fn() }))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an IPC event fake: the handler reads only sender.id.
const event = { sender: { id: 7 } } as unknown as IpcMainInvokeEvent
const ORCA = {
  openLinksInApp: true,
  httpLinkClickBehavior: 'open',
  openLinksInAppPreferencePrompted: true
} as const

async function setup() {
  const opened = await fixture()
  await opened.store.updateSettingsAndFlush({
    openLinksInApp: false,
    httpLinkClickBehavior: 'ask',
    openLinksInAppPreferencePrompted: false
  })
  const storedLinks = () => {
    const { openLinksInApp, httpLinkClickBehavior, openLinksInAppPreferencePrompted } =
      opened.readState().settings
    return { openLinksInApp, httpLinkClickBehavior, openLinksInAppPreferencePrompted }
  }
  return { ...opened, storedLinks }
}

describe('link preference writes acknowledge only committed state', () => {
  it('holds the reply until the write commits, and the disk already has it when the reply lands', async () => {
    const { store, authority, storedLinks } = await setup()
    const gate = authority.pause()
    let replied = false
    const reply = handleSettingsSet(store, undefined, event, { ...ORCA }).then((value) => {
      replied = true
      return value
    })
    await gate.started.promise
    expect(replied).toBe(false)
    expect(storedLinks().openLinksInApp).toBe(false)
    gate.finish.resolve()
    const { result } = await reply
    // Read the authority directly, without flushing: the acknowledgement implies the commit.
    expect(storedLinks()).toEqual(ORCA)
    expect(result).toMatchObject(ORCA)
  })

  it('rejects a failed write, rolls it back, and a committed read reports the stored choice', async () => {
    const { store, authority, storedLinks } = await setup()
    authority.failNextWrite()
    await expect(handleSettingsSet(store, undefined, event, { ...ORCA })).rejects.toThrow()
    expect(store.getSettings().openLinksInApp).toBe(false)
    const committed = await readCommittedSettings(store)
    expect(committed).toMatchObject({ openLinksInApp: false, httpLinkClickBehavior: 'ask' })
    expect(storedLinks()).toMatchObject({ openLinksInApp: false, httpLinkClickBehavior: 'ask' })
  })

  it('answers a committed read only after an in-flight write settles', async () => {
    const { store, authority, storedLinks } = await setup()
    const gate = authority.pause()
    const write = handleSettingsSet(store, undefined, event, { ...ORCA })
    await gate.started.promise
    const read = deferred<void>()
    let committed: Awaited<ReturnType<typeof readCommittedSettings>> | undefined
    void readCommittedSettings(store).then((value) => {
      committed = value
      read.resolve()
    })
    await Promise.resolve()
    expect(committed).toBeUndefined()
    gate.finish.resolve()
    await write
    await read.promise
    expect(committed).toMatchObject(ORCA)
    expect(storedLinks()).toEqual(ORCA)
  })
})
