import type { EmulatorAddedFile } from '../../../shared/emulator/emulator-added-file'
import { basename } from 'node:path'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import { freeFileName, readDroppedFileType } from '../emulator-dropped-file'
import { EmulatorError } from '../emulator-errors'
import { ensureAdbOk } from './android-adb-result'
import { installAndroidApk } from './android-capability-operations'
import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'

// Large APKs and videos outlast the runner's default minute.
const TRANSFER_TIMEOUT_MS = 10 * 60_000
const PUSH_FOLDERS = { image: 'Pictures', video: 'Movies', other: 'Download' } as const

export async function addFileToAndroid(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  filePath: string
): Promise<EmulatorAddedFile> {
  const type = await readDroppedFileType(filePath)
  if (type === 'simulator-app') {
    throw new EmulatorError('emulator_unsupported', emulatorFailureText('iosAppOnAndroid'))
  }
  const transfer: AndroidCommandRunner = (binary, args) =>
    runner(binary, args, { timeoutMs: TRANSFER_TIMEOUT_MS })
  if (type === 'apk') {
    await installAndroidApk(transfer, sdk, serial, filePath, { reinstall: true })
    return { kind: 'app' }
  }
  const folder = `/sdcard/${PUSH_FOLDERS[type]}/`
  const name = await freeDeviceName(runner, sdk, serial, folder, basename(filePath))
  const saved = `${folder}${name}`
  ensureAdbOk(await transfer(sdk.adb, ['-s', serial, 'push', filePath, saved]), 'adb push')
  const scanned = await scanPushedFile(runner, sdk, serial, saved)
  if (!scanned && type !== 'other') {
    throw new EmulatorError('emulator_error', emulatorFailureText('mediaScanFailed', { name }))
  }
  return { kind: type === 'other' ? 'files' : 'photos', name }
}

/** Android 17 hides a pushed file from gallery apps until it is scanned, and Android 9 never lists it. */
async function scanPushedFile(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  path: string
): Promise<boolean> {
  const shell = (...args: string[]) => runner(sdk.adb, ['-s', serial, 'shell', ...args])
  const level = Number((await shell('getprop', 'ro.build.version.sdk')).stdout)
  // The provider's scan_file takes a path only from Android 11 on.
  if (level > 0 && level < 30) {
    const uri = `file://${path.split('/').map(encodeURIComponent).join('/')}`
    const action = 'android.intent.action.MEDIA_SCANNER_SCAN_FILE'
    return (await shell('am', 'broadcast', '-a', action, '-d', quotePosixShell(uri))).code === 0
  }
  const scan = ['content', 'call', '--method', 'scan_file', '--uri', 'content://media', '--arg']
  const scanned = await shell(...scan, quotePosixShell(path))
  // `content` exits 0 when the provider fails and only says so on stderr.
  return scanned.code === 0 && !/Error while accessing provider/i.test(scanned.stderr)
}

/** `adb push` overwrites silently, so a taken name gets a copy suffix first. */
async function freeDeviceName(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  folder: string,
  name: string
): Promise<string> {
  const listing = await runner(sdk.adb, ['-s', serial, 'shell', 'ls', '-a', folder])
  // A folder nothing has been saved to yet does not exist; any other failure must not overwrite.
  if (!listing.stderr.includes('No such file')) {
    ensureAdbOk(listing, 'adb ls')
  }
  return freeFileName(name, listing.stdout.split(/\r?\n/))
}
