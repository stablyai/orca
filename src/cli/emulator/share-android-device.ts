import { shareAndroidVideoSource } from '../../shared/remote-runtime/requests/share-android-video-source'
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
      (id, part) => local.call('emulator.androidApkUpload', { device, id, part })
    )
  } finally {
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
}
