import { EmulatorError } from '../emulator-errors'
import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { parseWmSize, wmSizeArgs } from './adb-devices'
import { ensureAdbOk } from './android-adb-result'
import {
  installApkArgs,
  monkeyLaunchArgs,
  parseLauncherActivity,
  queryLauncherActivitiesArgs,
  startActivityArgs,
  startLauncherActivityArgs
} from './android-app-control'
import { permissionArgs, type AndroidPermissionOp } from './android-permissions'
import { logcatArgs, parseLogcatLine, type LogcatEntry } from './android-logcat'
import { parseUiAutomatorXml, type AndroidAxNode } from './uiautomator-tree'

const UIAUTOMATOR_DUMP_PATH = '/sdcard/window_dump.xml'
// A stuck package service falls back to monkey instead of holding the launch for the runner's minute.
const LAUNCHER_QUERY_TIMEOUT_MS = 10_000

export async function installAndroidApk(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  apkPath: string,
  options?: { reinstall?: boolean }
): Promise<void> {
  const result = await runner(sdk.adb, installApkArgs(serial, apkPath, options))
  // adb install can exit 0 while printing "Failure [...]" to stdout.
  if (result.code !== 0 || /Failure|Error/i.test(`${result.stdout}${result.stderr}`)) {
    throw new EmulatorError(
      'emulator_error',
      `adb install failed: ${(result.stderr || result.stdout).trim() || 'unknown error'}`
    )
  }
}

export async function launchAndroidApp(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  packageName: string,
  activity?: string
): Promise<void> {
  const args =
    activity && activity.trim() !== ''
      ? startActivityArgs(serial, `${packageName}/${activity}`)
      : await launcherLaunchArgs(runner, sdk, serial, packageName)
  // Older Android releases return exit 0 after am start reports an activity launch failure.
  ensureAdbOk(await runner(sdk.adb, args), 'adb launch', { checkErrorOutput: true })
}

async function launcherLaunchArgs(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  packageName: string
): Promise<string[]> {
  const resolved = await runner(sdk.adb, queryLauncherActivitiesArgs(serial, packageName), {
    timeoutMs: LAUNCHER_QUERY_TIMEOUT_MS
  })
  const component = parseLauncherActivity(resolved.stdout, packageName)
  return component
    ? startLauncherActivityArgs(serial, component)
    : monkeyLaunchArgs(serial, packageName)
}

export async function setAndroidPermission(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  op: AndroidPermissionOp,
  packageName: string,
  permission?: string
): Promise<void> {
  ensureAdbOk(
    await runner(sdk.adb, permissionArgs(serial, op, packageName, permission)),
    'adb permission'
  )
}

export async function dumpAndroidAccessibilityTree(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string
): Promise<AndroidAxNode> {
  // uiautomator reports idle/root failures with exit 0 and leaves the previous XML untouched.
  ensureAdbOk(
    await runner(sdk.adb, ['-s', serial, 'shell', 'uiautomator', 'dump', UIAUTOMATOR_DUMP_PATH]),
    'uiautomator dump',
    { checkErrorOutput: true }
  )
  const [xml, wmSize] = await Promise.all([
    runner(sdk.adb, ['-s', serial, 'shell', 'cat', UIAUTOMATOR_DUMP_PATH]),
    // A device that cannot report its size still returns the tree, only without frames.
    runner(sdk.adb, wmSizeArgs(serial), { timeoutMs: 5_000 }).catch(() => null)
  ])
  return parseUiAutomatorXml(
    ensureAdbOk(xml, 'read ui dump').stdout,
    wmSize?.code === 0 ? parseWmSize(wmSize.stdout) : null
  )
}

export async function captureAndroidLogcat(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  options?: { lines?: number; filters?: readonly string[] }
): Promise<LogcatEntry[]> {
  // RPC reads need a one-shot dump; follow mode requires streaming.
  const result = ensureAdbOk(
    await runner(sdk.adb, logcatArgs(serial, { ...options, dump: true })),
    'adb logcat'
  )
  return result.stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map(parseLogcatLine)
}
