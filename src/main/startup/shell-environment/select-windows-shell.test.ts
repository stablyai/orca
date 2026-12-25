import { describe, expect, it } from 'vitest'
import { selectWindowsShell } from './windows-shell-path-hydration'

const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
const INBOX = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const chain = (family: 'powershell.exe' | 'pwsh.exe'): string[] =>
  family === 'pwsh.exe' ? [PWSH, INBOX] : [INBOX]

describe('selectWindowsShell', () => {
  it.each(['pwsh', 'pwsh.exe', 'PWSH'])('resolves %s through the pwsh spawn chain', (shell) => {
    expect(selectWindowsShell({ shell }, () => null, chain)).toEqual({
      kind: 'shell',
      shell: PWSH,
      gitBashPath: null,
      fallback: INBOX
    })
  })

  it('resolves extensionless powershell through the powershell spawn chain', () => {
    expect(
      selectWindowsShell(
        { shell: 'powershell', implementation: 'powershell.exe' },
        () => null,
        chain
      )
    ).toEqual({ kind: 'shell', shell: INBOX, gitBashPath: null, fallback: null })
  })
})
