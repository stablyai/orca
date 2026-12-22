import type { EmulatorAddedFile } from '../../shared/emulator/emulator-added-file'
import { runProcess } from '@orca/process-host'
import { randomUUID } from 'node:crypto'
import { copyFile, link, mkdir, readdir, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'
import { freeFileName, readDroppedFileType } from './emulator-dropped-file'
import { EmulatorError } from './emulator-errors'

// Large app bundles and videos take minutes on a cold simulator.
const TRANSFER_TIMEOUT_MS = 10 * 60_000
const LOCAL_STORAGE_GROUP = 'group.com.apple.FileProvider.LocalStorage'

async function simctl(args: string[]): Promise<string> {
  const result = await runProcess({
    program: 'xcrun',
    args: ['simctl', ...args],
    timeoutMs: TRANSFER_TIMEOUT_MS
  })
  if (result.timedOut || result.code !== 0) {
    throw new EmulatorError(
      'emulator_error',
      result.stderr.trim() || `simctl ${args[0]} failed or timed out.`
    )
  }
  return result.stdout
}

/** The folder Files shows as On My iPhone > Downloads. */
async function simulatorDownloadsDir(udid: string): Promise<string> {
  const groups = await simctl(['get_app_container', udid, 'com.apple.DocumentsApp', 'groups'])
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
    await simctl(['install', udid, filePath])
    return { kind: 'app' }
  }
  if (type === 'image' || type === 'video') {
    await simctl(['addmedia', udid, filePath])
    return { kind: 'photos' }
  }
  const downloads = await simulatorDownloadsDir(udid)
  await mkdir(downloads, { recursive: true })
  // Linking a finished copy into place never replaces a file, nor leaves half of one under the name.
  const partial = join(downloads, `.${randomUUID()}.partial`)
  try {
    await copyFile(filePath, partial)
    // Named after the copy, so an overlapping drop of the same file is already listed.
    const name = await freeFileName(basename(filePath), await readdir(downloads))
    await link(partial, join(downloads, name))
    return { kind: 'files', name }
  } finally {
    await rm(partial, { force: true }).catch(() => {})
  }
}
