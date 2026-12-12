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
  const quotedValue = quotePowerShellLiteral(value)
  // Why: .NET SetEnvironmentVariable always writes REG_SZ, downgrading existing REG_EXPAND_SZ entries.
  // Why: Registry.SetValue skips WM_SETTINGCHANGE, so notify Explorer/apps after disposing the key.
  const broadcast = `try{Add-Type -ErrorAction Stop -MemberDefinition '[DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageTimeoutW")]public static extern IntPtr SendMessageTimeoutW(IntPtr h,uint m,IntPtr w,string l,uint f,uint t,out UIntPtr r);' -Name NativeMethods -Namespace OrcaPath;$r=[UIntPtr]::Zero;[void][OrcaPath.NativeMethods]::SendMessageTimeoutW([IntPtr]0xffff,0x001A,[IntPtr]::Zero,'Environment',0x0002,1000,[ref]$r)}catch{}`
  const command = expandable
    ? `$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true);try{$k.SetValue('Path',${quotedValue},[Microsoft.Win32.RegistryValueKind]::ExpandString)}finally{if($k){$k.Dispose()}};${broadcast}`
    : `[Environment]::SetEnvironmentVariable('Path', ${quotedValue}, 'User')`
  await runWindowsPathCommand([
    '-NoProfile',
    '-Command',
    `${POWERSHELL_UTF8_OUTPUT_PREAMBLE}${command}`
  ])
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
