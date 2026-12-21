import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'

const ipcState = vi.hoisted(() => ({
  listeners: new Map<string, Set<(...args: unknown[]) => void>>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      let set = ipcState.listeners.get(channel)
      if (!set) {
        set = new Set()
        ipcState.listeners.set(channel, set)
      }
      set.add(listener)
    }),
    removeListener: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      ipcState.listeners.get(channel)?.delete(listener)
    })
  }
}))

import { createDetachedNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { registerSettingsGetSyncHandler } from './settings-get-sync-handler'

afterEach(() => {
  ipcState.listeners.clear()
})

function invokeSettingsGetSync(): { returnValue: unknown } {
  const listeners = ipcState.listeners.get('settings:get-sync')
  expect(listeners?.size).toBe(1)
  const event: { returnValue: unknown } = { returnValue: undefined }
  for (const listener of listeners ?? []) {
    listener(event)
  }
  return event
}

describe('registerSettingsGetSyncHandler', () => {
  it('returns settings synchronously and removes the listener on dispose', () => {
    const settings = { ...getDefaultSettings('/home/test'), terminalHiddenDeliveryGate: false }
    const dispose = registerSettingsGetSyncHandler(() => settings)

    const event = invokeSettingsGetSync()
    expect(event.returnValue).toBe(settings)

    dispose()
    expect(ipcState.listeners.get('settings:get-sync')?.size ?? 0).toBe(0)
  })

  it('sets returnValue to null on sync throw and async rejection without hanging', async () => {
    const disposeSyncThrow = registerSettingsGetSyncHandler(() => {
      throw new Error('sync boom')
    })
    expect(invokeSettingsGetSync().returnValue).toBeNull()
    disposeSyncThrow()

    const disposeAsyncReject = registerSettingsGetSyncHandler(async () => {
      throw new Error('async boom')
    })
    const rejectEvent = invokeSettingsGetSync()
    await vi.waitFor(() => expect(rejectEvent.returnValue).toBeNull())
    disposeAsyncReject()

    const settings = { ...getDefaultSettings('/home/test'), terminalMainSideEffectAuthority: false }
    const disposeAsyncOk = registerSettingsGetSyncHandler(async () => settings)
    const okEvent = invokeSettingsGetSync()
    await vi.waitFor(() => expect(okEvent.returnValue).toBe(settings))
    disposeAsyncOk()
  })
})

describe('createDetachedNativeSettingsProjection.applySettings', () => {
  it('updates getSettings() and notifies subscribed listeners with changed keys', () => {
    const projection = createDetachedNativeSettingsProjection('/home/test')
    const initial = projection.getSettings()
    const received: { updates: Record<string, unknown>; settings: unknown }[] = []
    const unsubscribe = projection.onSettingsChanged((updates, current) => {
      received.push({ updates: { ...updates }, settings: current })
    })

    const next = {
      ...initial,
      terminalHiddenDeliveryGate: false,
      httpProxyUrl: 'http://127.0.0.1:8080'
    }
    projection.applySettings(next)

    expect(projection.getSettings()).toBe(next)
    expect(received).toHaveLength(1)
    expect(received[0]?.updates).toEqual({
      terminalHiddenDeliveryGate: false,
      httpProxyUrl: 'http://127.0.0.1:8080'
    })
    expect(received[0]?.settings).toBe(next)

    unsubscribe()
    const afterUnsub = { ...next, terminalMainSideEffectAuthority: false }
    projection.applySettings(afterUnsub)
    expect(projection.getSettings()).toBe(afterUnsub)
    expect(received).toHaveLength(1)
  })

  it('performs 0 backend RPCs and 0 disk/store reads across N=10 and 10N=100 settings:get-sync calls', () => {
    const projection = createDetachedNativeSettingsProjection('/home/test')
    const pushed = { ...projection.getSettings(), terminalHiddenDeliveryGate: false }
    projection.applySettings(pushed)

    const getSettingsSpy = vi.spyOn(projection, 'getSettings')
    const coreWriteSpy = vi.spyOn(projection, 'requestCoreWrite')
    const settingsChangedSpy = vi.fn()
    const unsubscribe = projection.onSettingsChanged(settingsChangedSpy)
    const readFileSyncSpy = vi.spyOn(fs, 'readFileSync')
    const openSyncSpy = vi.spyOn(fs, 'openSync')
    const statSyncSpy = vi.spyOn(fs, 'statSync')
    const existsSyncSpy = vi.spyOn(fs, 'existsSync')
    const dispose = registerSettingsGetSyncHandler(() => projection.getSettings())

    try {
      const measure = (n: number) => {
        const beforeReads = getSettingsSpy.mock.calls.length
        const beforeDisk =
          readFileSyncSpy.mock.calls.length +
          openSyncSpy.mock.calls.length +
          statSyncSpy.mock.calls.length +
          existsSyncSpy.mock.calls.length
        const beforeRpcs = coreWriteSpy.mock.calls.length + settingsChangedSpy.mock.calls.length

        for (let i = 0; i < n; i++) {
          expect(invokeSettingsGetSync().returnValue).toBe(pushed)
        }

        return {
          inMemoryReads: getSettingsSpy.mock.calls.length - beforeReads,
          diskOrStoreReads:
            readFileSyncSpy.mock.calls.length +
            openSyncSpy.mock.calls.length +
            statSyncSpy.mock.calls.length +
            existsSyncSpy.mock.calls.length -
            beforeDisk,
          backendRpcs:
            coreWriteSpy.mock.calls.length + settingsChangedSpy.mock.calls.length - beforeRpcs
        }
      }

      expect(measure(10)).toEqual({ inMemoryReads: 10, diskOrStoreReads: 0, backendRpcs: 0 })
      expect(measure(100)).toEqual({ inMemoryReads: 100, diskOrStoreReads: 0, backendRpcs: 0 })
    } finally {
      dispose()
      unsubscribe()
      vi.restoreAllMocks()
    }
  })
})
