import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import { EmulatorError } from '../emulator-errors'
import { ensureAdbOk } from './android-adb-result'
import type { AndroidCommandRunner } from './android-command-runner'
import { androidShellArgs } from './android-input-commands'
import type { AndroidSdkPaths } from './android-sdk-discovery'

export async function openAndroidUrl(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  link: string
): Promise<void> {
  // The device's shell re-parses what adb sends, so the untrusted link is quoted for it.
  const command = ['am', 'start', '-a', 'android.intent.action.VIEW', '-d', quotePosixShell(link)]
  const result = await runner(sdk.adb, androidShellArgs(serial, command), { timeoutMs: 30_000 })
  if (/unable to resolve Intent/i.test(`${result.stdout}\n${result.stderr}`)) {
    throw new EmulatorError('emulator_url_unhandled', emulatorFailureText('noAppForUrl'))
  }
  // Older Android releases report a failed start with exit 0.
  ensureAdbOk(result, 'adb open link', { checkErrorOutput: true })
}
