import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { RuntimeClient } from '../runtime/client'
import {
  APK_CHUNK_BYTES,
  MAX_APK_BYTES,
  type AndroidApkPart
} from '../../shared/emulator/android-apk-transfer'
export async function uploadDeviceApk(
  client: RuntimeClient,
  cwd: string,
  path: string,
  device: string
) {
  if (!path.toLowerCase().endsWith('.apk')) {
    throw new Error('Choose an APK file.')
  }
  const file = await open(resolve(cwd, path), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  const id = randomUUID()
  const send = (part: AndroidApkPart) =>
    client.call('emulator.androidApkUpload', { device, id, part }, { timeoutMs: 100000 })
  try {
    const before = await file.stat()
    if (!before.isFile() || before.size < 1 || before.size > MAX_APK_BYTES) {
      throw new Error('Choose a nonempty APK up to 512 MiB.')
    }
    try {
      await send({ action: 'start', size: before.size })
      const buffer = Buffer.alloc(APK_CHUNK_BYTES)
      let offset = 0
      while (offset < before.size) {
        const { bytesRead } = await file.read(
          buffer,
          0,
          Math.min(buffer.length, before.size - offset),
          offset
        )
        if (!bytesRead) {
          throw new Error('APK changed during upload.')
        }
        await send({ action: 'write', offset, data: buffer.toString('base64', 0, bytesRead) })
        offset += bytesRead
      }
      const after = await file.stat()
      if (
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs
      ) {
        throw new Error('APK changed during upload.')
      }
      return await send({ action: 'install' })
    } catch (error) {
      await send({ action: 'cancel' }).catch(() => {})
      throw error
    }
  } finally {
    await file.close()
  }
}
