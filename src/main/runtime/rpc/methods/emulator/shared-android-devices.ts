import { scrcpyVideoRegistry } from '../../../../emulator/scrcpy-video-registry'
import {
  SharedAndroidDeviceParams,
  PublishAndroidDeviceParams,
  SharedAndroidButtonParams
} from '../../../../../shared/rpc-contract/emulator/emulator-params'
import { defineMethod, defineStreamingMethod } from '../../core'
import { sharedAndroidDevices } from '../../../../emulator/android/shared-android-devices'

export const SHARED_ANDROID_METHODS = [
  defineMethod({
    name: 'emulator.androidShareSource',
    permission: 'host-admin',
    share: 'not-shared',
    params: SharedAndroidDeviceParams,
    handler: async ({ device }, ctx) => {
      if (ctx.pairedDeviceId) {
        throw new Error('Start sharing on the computer connected to the device.')
      }
      return { streamUrl: await scrcpyVideoRegistry.pairedUrl(device) }
    }
  }),
  defineStreamingMethod({
    name: 'emulator.shareAndroid',
    permission: 'host-admin',
    share: 'not-shared',
    params: PublishAndroidDeviceParams,
    handler: async ({ name, ownerHost }, context, emit) => {
      const { pairedDeviceId, connectionId, sendBinary, registerBinaryMessageHandler, signal } =
        context
      if (
        context.clientKind !== 'runtime' ||
        !pairedDeviceId ||
        !connectionId ||
        !sendBinary ||
        !registerBinaryMessageHandler
      ) {
        throw new Error('Sharing requires a paired desktop connection.')
      }
      let finish = () => {}
      const ended = new Promise<void>((resolve) => {
        finish = resolve
      })
      const device = sharedAndroidDevices.publish(
        pairedDeviceId,
        name,
        (input) => {
          if (sendBinary(Buffer.from(input)) === false) {
            finish()
          }
        },
        ownerHost
      )
      const unregister = registerBinaryMessageHandler((bytes) => {
        try {
          device.push(bytes)
        } catch {
          finish()
        }
      })
      try {
        context.runtime.registerSubscriptionCleanup(device.id, finish, connectionId)
        signal?.addEventListener('abort', finish, { once: true })
        emit({ type: 'ready', id: device.id })
        if (!signal?.aborted) {
          await ended
        }
      } finally {
        signal?.removeEventListener('abort', finish)
        unregister()
        device.close()
      }
    }
  }),
  defineMethod({
    name: 'emulator.sharedAndroidDevices',
    permission: 'host-admin',
    share: 'not-shared',
    params: null,
    handler: () => sharedAndroidDevices.list()
  }),
  defineMethod({
    name: 'emulator.sharedAndroidButton',
    permission: 'host-admin',
    share: 'not-shared',
    params: SharedAndroidButtonParams,
    handler: ({ device, key }) => {
      sharedAndroidDevices.get(device).send(JSON.stringify({ key, shift: false }))
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'emulator.openSharedAndroid',
    permission: 'host-admin',
    share: 'not-shared',
    params: SharedAndroidDeviceParams,
    handler: async ({ device }) => {
      const streamUrl = await sharedAndroidDevices.get(device).open()
      return {
        attached: true,
        info: {
          deviceUdid: device,
          backend: 'android',
          streamUrl,
          wsUrl: streamUrl.replace(/^http:/, 'ws:').replace('/stream.scrcpy', '/control.scrcpy')
        }
      }
    }
  })
]
