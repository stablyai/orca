import type { EmulatorAddedFile } from '../../shared/emulator/emulator-added-file'
import { installSimulatorApp } from './simulator-app-control'
import { runSimctl } from './simctl-command'
import { randomUUID } from 'node:crypto'
import { copyFile, link, mkdir, readdir, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'
import { freeFileName, readDroppedFileType } from './emulator-dropped-file'
import { EmulatorError } from './emulator-errors'

// Large app bundles and videos take minutes on a cold simulator.
const TRANSFER_TIMEOUT_MS = 10 * 60_000
// `simctl addmedia` can hang for a whole simulator boot; a photo must not hold later drops for ten minutes.
const PHOTO_TIMEOUT_MS = 2 * 60_000
const LOCAL_STORAGE_GROUP = 'group.com.apple.FileProvider.LocalStorage'

/** The folder Files shows as On My iPhone > Downloads. */
async function simulatorDownloadsDir(udid: string): Promise<string> {
  const groups = await runSimctl(['get_app_container', udid, 'com.apple.DocumentsApp', 'groups'])
  const root = groups
    .split('\n')
    .map((line) => line.split('\t'))
    .find(([id]) => id === LOCAL_STORAGE_GROUP)?.[1]
  if (!root) {
    throw new EmulatorError('emulator_error', emulatorFailureText('noFilesStorage'))
  }
  return join(root, 'File Provider Storage', 'Downloads')
}

export async function addFileToSimulator(
  udid: string,
  filePath: string
): Promise<EmulatorAddedFile> {
  const type = await readDroppedFileType(filePath)
  if (type === 'apk') {
    throw new EmulatorError('emulator_unsupported', emulatorFailureText('androidAppOnIos'))
  }
  if (type === 'simulator-app') {
    await installSimulatorApp(udid, filePath, TRANSFER_TIMEOUT_MS)
    return { kind: 'app' }
  }
  if (type === 'image' || type === 'video') {
    await runSimctl(
      ['addmedia', udid, filePath],
      type === 'image' ? PHOTO_TIMEOUT_MS : TRANSFER_TIMEOUT_MS
    )
    return { kind: 'photos' }
  }
  const downloads = await simulatorDownloadsDir(udid)
  await mkdir(downloads, { recursive: true })
  // Linking a finished copy into place never replaces a file, nor leaves half of one under the name.
  const partial = join(downloads, `.${randomUUID()}.partial`)
  try {
    await copyFile(filePath, partial)
    // Named after the copy, so a file saved meanwhile on the device is already listed.
    const name = await freeFileName(basename(filePath), await readdir(downloads))
    await link(partial, join(downloads, name))
    return { kind: 'files', name }
  } finally {
    await rm(partial, { force: true }).catch(() => {})
  }
}
