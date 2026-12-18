import type { AndroidApkPart } from '../../../shared/emulator/android-apk-transfer'
import { scrcpyVideoRegistry } from '../scrcpy-video-registry'
import { androidApkTransfers } from './android-apk-transfers'

export async function receiveAndroidApk(
  device: string,
  owner: string,
  id: string,
  part: AndroidApkPart,
  viewer?: AbortSignal
) {
  const install = scrcpyVideoRegistry.installer(device)
  if (!install && part.action !== 'cancel') {
    throw new Error('Reconnect to the Android device before dropping an APK.')
  }
  await androidApkTransfers.accept(
    device,
    owner,
    id,
    part,
    async (path) => {
      viewer?.throwIfAborted()
      if (!install || scrcpyVideoRegistry.installer(device) !== install) {
        throw new Error('The Android device disconnected during upload.')
      }
      await install(path)
    },
    viewer
  )
}
