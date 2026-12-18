import { mkdtemp, open, rm, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AndroidApkPart } from '../../../shared/emulator/android-apk-transfer'

type StagedApk = { file: FileHandle; path: string; directory: string }
type Upload = {
  owner: string
  install: (path: string) => Promise<void>
  id: string
  size: number
  offset: number
  busy: boolean
  cancelled: boolean
  staged: Promise<StagedApk>
  detachViewer?: () => void
  installing?: Promise<void>
  timer?: NodeJS.Timeout
}

async function stage(): Promise<StagedApk> {
  const directory = await mkdtemp(join(tmpdir(), 'orca-device-apk-'))
  const path = join(directory, 'app.apk')
  try {
    return { directory, path, file: await open(path, 'wx', 0o600) }
  } catch (error) {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
    throw error
  }
}

export class AndroidApkTransfers {
  private readonly uploads = new Map<string, Upload>()

  async accept(
    device: string,
    owner: string,
    id: string,
    part: AndroidApkPart,
    install: (path: string) => Promise<void>,
    viewer?: AbortSignal
  ) {
    let upload = this.uploads.get(device)
    if (part.action === 'start') {
      viewer?.throwIfAborted()
      if (upload || this.uploads.size >= 4) {
        throw new Error('Another APK transfer is in progress. Try again when it finishes.')
      }
      upload = {
        owner,
        install,
        id,
        size: part.size,
        offset: 0,
        busy: false,
        cancelled: false,
        staged: stage()
      }
      this.uploads.set(device, upload)
      if (viewer) {
        const stop = () => {
          if (this.uploads.get(device) === upload) {
            void this.cancel(device).catch((error) =>
              console.warn('Failed to clean up revoked APK', error)
            )
          }
        }
        viewer.addEventListener('abort', stop, { once: true })
        upload.detachViewer = () => viewer.removeEventListener('abort', stop)
      }
    }
    if (!upload || upload.owner !== owner || upload.id !== id) {
      throw new Error('The APK transfer expired or the device disconnected. Drop the APK again.')
    }
    if (part.action === 'cancel') {
      await this.cancel(device)
      return
    }
    if (upload.busy || upload.cancelled) {
      upload.cancelled = true
      throw new Error('The Android device is processing another APK request.')
    }
    upload.busy = true
    clearTimeout(upload.timer)
    try {
      const staged = await upload.staged
      if (upload.cancelled) {
        throw new Error('APK transfer cancelled.')
      }
      if (part.action === 'write') {
        const bytes = Buffer.from(part.data, 'base64')
        if (part.offset !== upload.offset || upload.offset + bytes.length > upload.size) {
          throw new Error('APK transfer interrupted. Drop the APK again.')
        }
        await staged.file.writeFile(bytes)
        if (upload.cancelled) {
          throw new Error('APK transfer cancelled.')
        }
        upload.offset += bytes.length
      }
      if (part.action === 'install') {
        if (upload.offset !== upload.size) {
          throw new Error('The APK upload is incomplete.')
        }
        await staged.file.close()
        if (upload.cancelled) {
          throw new Error('APK transfer cancelled.')
        }
        upload.installing = upload.install(staged.path)
        await upload.installing
        upload.cancelled = true
      }
    } catch (error) {
      upload.cancelled = true
      throw error
    } finally {
      upload.busy = false
      if (upload.cancelled) {
        // A cleanup error must not change the install receipt or hide the original failure.
        await this.cancel(device).catch((error) =>
          console.warn('Failed to clean up staged APK', error)
        )
      } else {
        upload.timer = setTimeout(
          () =>
            void this.cancel(device).catch((error) =>
              console.warn('Failed to clean up expired APK', error)
            ),
          60_000
        ).unref()
      }
    }
  }

  async cancel(device: string) {
    const upload = this.uploads.get(device)
    if (!upload) {
      return
    }
    upload.cancelled = true
    clearTimeout(upload.timer)
    if (upload.busy) {
      // A publisher may have lost its RPC while ADB is still reading the staged file.
      await upload.installing?.catch(() => {})
      return
    }
    upload.detachViewer?.()
    this.uploads.delete(device)
    const staged = await upload.staged.catch(() => null)
    if (staged) {
      try {
        await staged.file.close()
      } finally {
        await rm(staged.directory, { recursive: true, force: true, maxRetries: 3 })
      }
    }
  }
}

export const androidApkTransfers = new AndroidApkTransfers()
