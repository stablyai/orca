import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'

export function installApkArgs(
  serial: string,
  apkPath: string,
  options?: { reinstall?: boolean }
): string[] {
  const args = ['-s', serial, 'install']
  if (options?.reinstall) {
    args.push('-r')
  }
  args.push(apkPath)
  return args
}

const MAIN_ACTION = 'android.intent.action.MAIN'
const LAUNCHER_CATEGORY = 'android.intent.category.LAUNCHER'

// Quoted: `adb shell` re-parses its args, so `$` in a nested class name would expand away.
export function startActivityArgs(serial: string, component: string): string[] {
  return ['-s', serial, 'shell', 'am', 'start', '-n', quotePosixShell(component)]
}

// The intent and flags of a launcher-icon tap, so a running app resumes its task instead of stacking an activity.
export function startLauncherActivityArgs(serial: string, component: string): string[] {
  return [
    '-s',
    serial,
    'shell',
    'am',
    'start',
    '-a',
    MAIN_ACTION,
    '-c',
    LAUNCHER_CATEGORY,
    '--activity-reset-task-if-needed',
    '-n',
    quotePosixShell(component)
  ]
}

// query-activities, not resolve-activity: with two launcher activities resolve returns the system chooser.
export function queryLauncherActivitiesArgs(serial: string, packageName: string): string[] {
  return [
    '-s',
    serial,
    'shell',
    'cmd',
    'package',
    'query-activities',
    '--brief',
    '-a',
    MAIN_ACTION,
    '-c',
    LAUNCHER_CATEGORY,
    quotePosixShell(packageName)
  ]
}

// Null for "No activities found" or a device without `cmd package` (API < 24).
export function parseLauncherActivity(output: string, packageName: string): string | null {
  return (
    output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith(`${packageName}/`)) ?? null
  )
}

// Fallback only: monkey resets rotation, and its default key mix aborts on devices without system keys (#34769).
export function monkeyLaunchArgs(serial: string, packageName: string): string[] {
  return [
    '-s',
    serial,
    'shell',
    'monkey',
    '-p',
    packageName,
    '-c',
    LAUNCHER_CATEGORY,
    '--pct-syskeys',
    '0',
    '1'
  ]
}
