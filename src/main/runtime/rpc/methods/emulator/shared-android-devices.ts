import { receiveAndroidApk } from '../../../../emulator/android/receive-android-apk'
import { scrcpyVideoRegistry } from '../../../../emulator/scrcpy-video-registry'
import {
  AndroidApkUploadParams,
  SharedAndroidScreenParams,
  AndroidApkReceiptParams,
  SharedAndroidDeviceParams,
  PublishAndroidDeviceParams,
  SharedAndroidButtonParams
} from '../../../../../shared/rpc-contract/emulator/emulator-params'
import { defineMethod, defineStreamingMethod } from '../../core'
import { sharedAndroidDevices } from '../../../../emulator/android/shared-android-devices'

export const SHARED_ANDROID_METHODS = [
  defineMethod({
    name: 'emulator.androidShareScreenState',
    permission: 'host-admin',
    share: 'not-shared',
    params: SharedAndroidScreenParams,
    handler: ({ device, screenOn }, context) => {
      const share = sharedAndroidDevices.get(device)
      if (share.owner !== context.pairedDeviceId) {
        throw new Error('Only the device host can report its display state.')
      }
      share.screenOn = screenOn
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'emulator.androidApkUpload',
    permission: 'host-admin',
    share: 'not-shared',
    params: AndroidApkUploadParams,
    handler: async ({ device, id, part }, context) => {
      const owner = context.pairedDeviceId ?? 'host'
      if (device.startsWith('shared-android:')) {
        await sharedAndroidDevices.get(device).upload(id, part, owner)
      } else {
        const viewer = context.pairedDeviceId
          ? scrcpyVideoRegistry.activeViewer(device, owner)
          : undefined
        if (context.pairedDeviceId && !viewer && part.action !== 'cancel') {
          throw new Error('Open this Android device on this desktop before uploading an APK.')
        }
        await receiveAndroidApk(device, owner, id, part, viewer)
      }
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'emulator.androidApkReceipt',
    permission: 'host-admin',
    share: 'not-shared',
    params: AndroidApkReceiptParams,
    handler: ({ device, request, error }, context) => {
      const share = sharedAndroidDevices.get(device)
      if (share.owner !== context.pairedDeviceId) {
        throw new Error('Only the device host can acknowledge an install.')
      }
      share.acknowledge(request, error)
      return { ok: true }
    }
  }),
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
    handler: async ({ name, ownerHost, apkInstall, backend }, context, emit) => {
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
        ownerHost,
        apkInstall,
        backend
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
        emit({
          type: 'ready',
          id: device.id,
          backend: backend ?? 'android',
          screenState: backend !== 'ios'
        })
        if (!signal?.aborted) {
          await ended
        }
      } finally {
        signal?.removeEventListener('abort', finish)
        context.runtime.cleanupSubscription(device.id)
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
          backend: sharedAndroidDevices.get(device).backend,
          streamUrl,
          wsUrl: streamUrl
            .replace(/^http:/, 'ws:')
            .replace('/stream.scrcpy', '/control.scrcpy')
            .replace('/stream.avcc', '/control.simulator')
        }
      }
    }
  })
]
