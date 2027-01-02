import { quoteStartupArg } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { quotePosixShell } from '../../../../../../shared/shell/launch/shell-argument-quoting'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { venvInterpreterSegments } from '../../../../../../shared/editor/notebooks/notebook-venv-location'
import { quotePowerShellLiteral } from '../../../../../../shared/shell/launch/powershell-native-argument'

function shellQuote(path: string, windows: boolean): string {
  if (windows) {
    return quotePowerShellLiteral(path)
  }
  return path.includes('\\') ? quoteStartupArg(path, 'posix') : quotePosixShell(path)
}

/** PowerShell runs a quoted program path only through `&`. */
function shellProgram(path: string, windows: boolean): string {
  return windows ? `& ${shellQuote(path, windows)}` : shellQuote(path, windows)
}

/** Install's command as a shell line to copy; Install itself spawns without a shell. */
export function ipykernelInstallCommand(
  python: string,
  windows = getRendererAppPlatform() === 'win32'
): string {
  return `${shellProgram(python, windows)} -m pip install -U ipykernel`
}

/** Creating the notebook's venv as a shell line to copy, mirroring `createVirtualEnvironment`. */
export function venvSetupCommand(
  python: string,
  venvParent: string,
  windows = getRendererAppPlatform() === 'win32'
): string {
  const separator = windows ? '\\' : '/'
  const venv = `${venvParent.replace(/[\\/]$/, '')}${separator}.venv`
  const interpreter = [venv, ...venvInterpreterSegments(windows)].join(separator)
  const create = `${shellProgram(python, windows)} -m venv ${shellQuote(venv, windows)}`
  const install = ipykernelInstallCommand(interpreter, windows)
  // Windows PowerShell 5.1 has no `&&`; `$?` stops the install when venv failed.
  return windows ? `${create}; if ($?) { ${install} }` : `${create} && ${install}`
}
