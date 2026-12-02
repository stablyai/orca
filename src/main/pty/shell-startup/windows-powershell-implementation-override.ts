import { win32 as pathWin32 } from 'node:path'
import {
  resolveEffectiveWindowsPowerShell,
  shouldProbeWindowsPowerShellAvailability,
  type WindowsPowerShellImplementation
} from '../../providers/shell-launch/windows/powershell'
import { isPwshAvailableAsync } from './pwsh'

/** The Rust terminal host can't probe for pwsh, so `auto` is settled here the way the Node launch plan does. */
export async function resolveWindowsPowerShellImplementationAsync(
  implementation: WindowsPowerShellImplementation | undefined,
  shellOverride: string | undefined
): Promise<WindowsPowerShellImplementation | undefined> {
  const shell = shellOverride || process.env.ORCA_TERMINAL_WINDOWS_SHELL || 'powershell.exe'
  const shellFamily =
    pathWin32.basename(shell).toLowerCase() === 'powershell.exe' ? 'powershell.exe' : undefined
  if (
    process.platform !== 'win32' ||
    !shouldProbeWindowsPowerShellAvailability({ shellFamily, implementation })
  ) {
    return implementation
  }
  const pwshAvailable = await isPwshAvailableAsync()
  return (
    resolveEffectiveWindowsPowerShell({ shellFamily, implementation, pwshAvailable }) ??
    implementation
  )
}
