import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { droppedFileRefusal, lowerCaseExtension } from '../../shared/emulator/emulator-added-file'
import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { deconflictCopyName } from '../../shared/file-import/import-copy-name'
import { EmulatorError } from './emulator-errors'

export type DroppedFileType = 'apk' | 'simulator-app' | 'image' | 'video' | 'other'

// The formats both photo libraries import; `simctl addmedia` rejects webp, avif, webm and mkv.
const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.heic',
  '.heif',
  '.gif',
  '.tif',
  '.tiff',
  '.bmp'
])
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v'])
export async function readDroppedFileType(filePath: string): Promise<DroppedFileType> {
  const info = await stat(filePath).catch(() => {
    throw new EmulatorError('emulator_error', emulatorFailureText('droppedFileMissing'))
  })
  const refusal = droppedFileRefusal(basename(filePath), info.isDirectory())
  if (refusal) {
    throw new EmulatorError('emulator_unsupported', refusal.message)
  }
  if (info.isDirectory()) {
    return 'simulator-app'
  }
  const extension = lowerCaseExtension(basename(filePath))
  if (extension === '.apk') {
    return 'apk'
  }
  if (IMAGE_EXTENSIONS.has(extension)) {
    return 'image'
  }
  return VIDEO_EXTENSIONS.has(extension) ? 'video' : 'other'
}

const addsByDevice = new Map<string, Promise<void>>()

/** One add at a time per device: overlapping ones could pick the same free name. */
export function runDeviceAdd<T>(deviceId: string, add: () => Promise<T>): Promise<T> {
  return runKeyedSerializedOperation(addsByDevice, deviceId, add)
}

/** A name no listed file has; devices ignore case and may ignore Unicode composition. */
export function freeFileName(name: string, existing: string[]): Promise<string> {
  const key = (value: string): string => value.normalize('NFC').toLowerCase()
  const taken = new Set(existing.map(key))
  return deconflictCopyName(name, async (candidate) => taken.has(key(candidate)))
}
