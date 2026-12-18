import { shareAndroidVideoSource } from '../../shared/remote-runtime/requests/share-android-video-source'
import { RuntimeRpcFailureError } from '../runtime/connection/types'
import { RuntimeClient } from '../runtime/client'
import { resolveRemoteConnection } from '../runtime/pairing/runtime-remote-pairing'

export async function shareAndroidDevice(
  profile: string,
  hub: string,
  device: string,
  name: string
) {
  const connection = await resolveRemoteConnection(profile, null, hub)
  if (!connection) {
    throw new Error('Choose a paired hub.')
  }
  const local = new RuntimeClient(profile, undefined, null, null)
  const {
    result: { streamUrl }
  } = await local.call<{ streamUrl: string }>('emulator.androidShareSource', { device })
  const stop = new AbortController()
  const cancel = () => stop.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  try {
    await shareAndroidVideoSource(
      connection,
      streamUrl,
      name,
      stop.signal,
      () =>
        console.log(
          'Paired desktops can control the device and install APKs. Press Ctrl+C to stop.'
        ),
      async (id, part) => {
        const method = 'emulator.androidApkUpload'
        const options = { timeoutMs: 100_000 }
        try {
          return await local.call(method, { device, id, part }, options)
        } catch (error) {
          if (part.action !== 'install' || error instanceof RuntimeRpcFailureError) {
            throw error
          }
          // A disconnected RPC can leave ADB running. Rejoin the owner's drain by transfer ID.
          await local
            .call(method, { device, id, part: { action: 'cancel' } }, options)
            .catch(() => {})
          throw new Error('APK installation outcome unknown. Check the device.', { cause: error })
        }
      }
    )
  } finally {
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
}
