import { ProfileStateSqliteAuthority } from '../../../../persistence/profile-state/profile-state-sqlite-authority'
import { ProfileStateWriterError } from '../../../../persistence/profile-state/writer/profile-state-writer-errors'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { androidViewerAccess } from '../../../emulator/android-viewer-access'
import { scrcpyVideoRegistry } from '../../../../emulator/scrcpy-video-registry'
import { SHARED_ANDROID_METHODS } from './shared-android-devices'
import { androidApkTransfers } from '../../../../emulator/android/android-apk-transfers'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { EMULATOR_HOST_SETTINGS_METHODS } from './emulator-host-settings'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
it('persists concurrent audience edits on the selected host and refuses non-desktop writers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-device-access-'))
  try {
    const dataFile = join(dir, 'state.json')
    const store = createSqliteTestStore(Store, { dataFile })
    const rpc = new RpcDispatcher({
      runtime: new OrcaRuntimeService(store),
      methods: EMULATOR_HOST_SETTINGS_METHODS
    })
    const change = (device: string, options: Parameters<typeof rpc.dispatch>[1]) =>
      rpc.dispatch(
        {
          id: device,
          method: 'emulator.setDeviceAudience',
          authToken: 'test',
          params: { device, rule: { mode: 'hidden' } }
        },
        options
      )
    const paired = {
      callerScope: { kind: 'runtime-paired' as const, grants: [] },
      pairedDeviceId: 'desktop',
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
    }
    expect((await change('unapproved', { ...paired, clientCapabilities: [] })).ok).toBe(false)
    expect(
      (
        await change('browser', {
          ...paired,
          callerScope: { ...paired.callerScope, browser: true }
        })
      ).ok
    ).toBe(false)
    const responses = await Promise.all([change('pixel', paired), change('ipad', paired)])
    expect(responses.map((r) => r.ok)).toEqual([true, true])
    expect(readPersistedState(dataFile).settings.androidProjectDevices).toEqual({
      pixel: { mode: 'hidden' },
      ipad: { mode: 'hidden' }
    })
  } finally {
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('withdraws video, input and APK rights only from the excluded desktop on a live device', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-viewers-'))
  const device = { id: 'emulator-5554', name: 'Pixel', detail: 'emulator' }
  const stop = new AbortController()
  try {
    const store = createSqliteTestStore(Store, { dataFile: join(dir, 'state.json') })
    const rpc = new RpcDispatcher({
      runtime: new OrcaRuntimeService(store),
      methods: [...EMULATOR_HOST_SETTINGS_METHODS, ...SHARED_ANDROID_METHODS]
    })
    const request = (peer: string, method: string, params: unknown) =>
      rpc.dispatch(
        { id: randomUUID(), method, authToken: 'test', params },
        {
          callerScope: { kind: 'runtime-paired', grants: [] },
          pairedDeviceId: peer,
          clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
        }
      )
    const audience = (peers: string[]) =>
      request('admin', 'emulator.setDeviceAudience', {
        device: 'Pixel',
        rule: { mode: 'workspaces', workspaces: peers.map((peer) => ({ peer, workspace: 'demo' })) }
      })
    const transfer = randomUUID()
    const upload = (peer: string, action: 'start' | 'cancel') =>
      request(peer, 'emulator.androidApkUpload', {
        device: device.id,
        id: transfer,
        part: { action, size: 1 }
      })
    const access = androidViewerAccess(store, 'one', device, 'demo')
    const duringSave: boolean[] = []
    const unsubscribe = store.onStateWritten((domains) => {
      if (domains?.includes('settings')) {
        duringSave.push(access.allowed())
      }
    })
    expect((await audience(['one', 'two'])).ok).toBe(true)
    unsubscribe()
    expect(duringSave).toEqual([false])
    expect(access.allowed()).toBe(true)
    scrcpyVideoRegistry.register(
      device.id,
      () => {},
      async () => {}
    )
    scrcpyVideoRegistry.attachControl(device.id, { sendControl: () => true, videoSize: () => null })
    const open = (peer: string) =>
      scrcpyVideoRegistry.pairedUrl(device.id, androidViewerAccess(store, peer, device, 'demo'))
    const url = await open('one')
    const other = await open('two')
    expect(url).not.toBe(other)
    expect(new URL(url).port).toBe(new URL(other).port)
    expect((await upload('one', 'start')).ok).toBe(false)
    const first = await fetch(url, { signal: stop.signal })
    const second = await fetch(other, { signal: stop.signal })
    expect(scrcpyVideoRegistry.isWatchedLocally(device.id)).toBe(false)
    const leave = scrcpyVideoRegistry.subscribeLocal(device.id, () => {})
    expect(scrcpyVideoRegistry.isWatchedLocally(device.id)).toBe(true)
    leave()
    expect(scrcpyVideoRegistry.isWatchedLocally(device.id)).toBe(false)
    const control = new WebSocket(
      url.replace('http:', 'ws:').replace('stream.scrcpy', 'control.scrcpy')
    )
    await once(control, 'open')
    const closed = once(control, 'close')
    expect((await upload('outsider', 'start')).ok).toBe(false)
    expect((await upload('one', 'start')).ok).toBe(true)
    expect((await audience(['two'])).ok).toBe(true)
    await closed
    await expect(first.body?.getReader().read()).rejects.toThrow()
    expect((await fetch(url)).status).toBe(404)
    await expect(open('one')).rejects.toThrow('access')
    expect((await upload('one', 'cancel')).ok).toBe(false)
    expect((await audience(['one', 'two'])).ok).toBe(true)
    expect(await open('one')).not.toBe(url)
    expect((await fetch(url)).status).toBe(404)
    expect((await upload('one', 'start')).ok).toBe(false)
    expect((await upload('two', 'start')).ok).toBe(true)
    scrcpyVideoRegistry.pushFrame(device.id, {
      config: false,
      keyFrame: true,
      pts: '0',
      bytes: Uint8Array.of(42).buffer
    })
    expect((await second.body?.getReader().read())?.value?.at(-1)).toBe(42)
  } finally {
    stop.abort()
    scrcpyVideoRegistry.stop(device.id)
    await androidApkTransfers.cancel(device.id)
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('rolls back Android sharing when the writer cannot confirm the grant', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-device-access-'))
  try {
    const store = createSqliteTestStore(Store, { dataFile: join(dir, 'state.json') })
    store.updateSettings({ autoShareProjectEmulators: false })
    await store.flushPendingOrThrowAsync()
    vi.spyOn(
      ProfileStateSqliteAuthority.prototype,
      'writeSerializedDomains'
    ).mockImplementationOnce(() => {
      throw new ProfileStateWriterError('worker-exited', 'writer exited', 'indeterminate')
    })
    await expect(store.updateSettingsAndFlush({ autoShareProjectEmulators: true })).rejects.toThrow(
      'writer exited'
    )
    expect(store.getSettings().autoShareProjectEmulators).toBe(false)
  } finally {
    vi.restoreAllMocks()
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  }
})
