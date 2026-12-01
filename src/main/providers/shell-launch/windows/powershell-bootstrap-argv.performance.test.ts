import { expect, it } from 'vitest'
import { resolveWindowsShellLaunchArgs } from './shell-args'

const POWERSHELL_EXE = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const POWERSHELL_ARGV_CEILING_CHARS = 31_500

it('keeps PowerShell encoded bootstrap argv under the Windows CreateProcess ceiling with a 260-char cwd', () => {
  const longCwd = `C:\\${'segment\\'.repeat(32)}work`
  expect(longCwd.length).toBeGreaterThanOrEqual(260)

  const launch = resolveWindowsShellLaunchArgs(POWERSHELL_EXE, longCwd, 'C:\\')
  const fullCommandLine = `${POWERSHELL_EXE} ${launch.shellArgs.join(' ')}`

  expect(fullCommandLine.length).toBeLessThanOrEqual(POWERSHELL_ARGV_CEILING_CHARS)
})
