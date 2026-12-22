import type { EmulatorAddedFile } from '../../shared/emulator/emulator-added-file'
import { runProcess } from '@orca/process-host'
import { constants } from 'node:fs'
import { copyFile, mkdir, readdir, rm } from 'node:fs/promises'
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
  const name = await freeFileName(basename(filePath), await readdir(downloads))
  const saved = join(downloads, name)
  await copyFile(filePath, saved, constants.COPYFILE_EXCL).catch(async (error: unknown) => {
    // A half-written file would keep the name; an existing one is not ours to remove.
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      await rm(saved, { force: true })
    }
    throw error
  })
  return { kind: 'files', name }
}
