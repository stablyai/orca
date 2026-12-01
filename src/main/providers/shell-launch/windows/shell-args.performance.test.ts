import { expect, it } from 'vitest'
import { commandLineLength } from '../../../../shared/shell/launch/windows-command-line-budget'
import { resolveWindowsShellLaunchArgs } from './shell-args'

const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

// Guards #54357's claude wrapper growth (it removed startup --plugin-dir): the bootstrap-only PowerShell
// argv must fit CreateProcess's 32,767 characters with a MAX_PATH cwd still restored.
it('keeps the bootstrap-only PowerShell command line within budget at a 260-character cwd', () => {
  const cwd = `C:\\${'d'.repeat(257)}`
  const { shellArgs } = resolveWindowsShellLaunchArgs(POWERSHELL, cwd, 'C:\\')
  const encoded = shellArgs.at(-1) ?? ''
  const decoded = new TextDecoder('utf-16le').decode(Buffer.from(encoded, 'base64'))

  expect(cwd).toHaveLength(260)
  expect(decoded).toContain(cwd)
  expect(commandLineLength([POWERSHELL, ...shellArgs])).toBeLessThanOrEqual(31_500)
})
