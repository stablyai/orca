import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import { POWERSHELL_UTF8_OUTPUT_PREAMBLE } from '../../../shared/shell/launch/powershell-command-encoding'
import { quotePowerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'
import { WINDOWS_PATH_WRITE_TIMEOUT_MS } from './cli-install-constants'

export async function runMacPrivilegedCommand(command: string): Promise<void> {
  const result = await runProcess({
    program: 'osascript',
    args: ['-e', `do shell script ${quoteAppleScript(command)} with administrator privileges`],
    // Why: the OS authorization prompt is user-paced and previously had no deadline.
    timeoutMs: null
  })
  if (result.code !== 0) {
    throw processFailure('osascript', result)
  }
}

function quoteAppleScript(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

export async function writeWindowsUserPath(value: string, expandable: boolean): Promise<void> {
  await runWindowsPathCommand([
    '-NoProfile',
    '-Command',
    `${POWERSHELL_UTF8_OUTPUT_PREAMBLE}${windowsUserPathWriteScript(value, expandable)}`
  ])
}

function windowsUserPathWriteScript(value: string, expandable: boolean): string {
  const quoted = quotePowerShellLiteral(value)
  // An empty value goes through SetEnvironmentVariable too, which deletes Path as before.
  if (!expandable || value === '') {
    return `[Environment]::SetEnvironmentVariable('Path', ${quoted}, 'User')`
  }
  // Why: SetEnvironmentVariable always writes REG_SZ, so Windows would stop expanding %VAR% entries.
  // Deleting an absent variable through it sends the WM_SETTINGCHANGE broadcast without Add-Type.
  // Stop makes a failed write exit nonzero instead of being masked by the broadcast succeeding.
  return [
    "$ErrorActionPreference = 'Stop'",
    `[Microsoft.Win32.Registry]::SetValue('HKEY_CURRENT_USER\\Environment', 'Path', ${quoted}, [Microsoft.Win32.RegistryValueKind]::ExpandString)`,
    "[Environment]::SetEnvironmentVariable('OrcaUserPathBroadcast', $null, 'User')"
  ].join('; ')
}

// Private on purpose: its timeout retry is only safe for the idempotent PATH write above.
async function runWindowsPathCommand(args: string[]): Promise<string> {
  const run = () =>
    runProcess({
      program: windowsPowerShellPath(),
      args,
      timeoutMs: WINDOWS_PATH_WRITE_TIMEOUT_MS
    })
  let result = await run()
  // Setting PATH to a fixed value is idempotent, so one retry is safe even if the first landed.
  if (result.timedOut) {
    result = await run()
  }
  if (result.timedOut) {
    throw new Error(`Windows PATH command timed out after ${WINDOWS_PATH_WRITE_TIMEOUT_MS}ms.`)
  }
  if (result.code !== 0) {
    throw processFailure('powershell', result)
  }
  return result.stdout
}

function processFailure(
  program: string,
  result: { code: number | null; stderr: string; stdout: string }
): Error {
  const detail = result.stderr || result.stdout
  const error = new Error(detail || `${program} exited with code ${result.code ?? 'unknown'}`)
  Object.assign(error, { code: result.code, stderr: result.stderr })
  return error
}
