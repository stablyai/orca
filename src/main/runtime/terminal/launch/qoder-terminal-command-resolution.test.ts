import { expect, it } from 'vitest'
import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveQoderTerminalCommand } from './qoder-terminal-command-resolution'

// A host with only the alias installed, so the primary name in command position is replaced.
it.each<[AgentStartupShell, string, string]>([
  ['posix', `cd 'my dir' && qoderclicn --x`, `cd 'my dir' && qodercn --x`],
  ['posix', `wrap '&&' 'qoderclicn'`, `wrap '&&' 'qoderclicn'`],
  ['posix', `wrap \\&\\& qoderclicn`, `wrap \\&\\& qoderclicn`],
  ['posix', `wrap '&&' 'qoderclicn' && qoderclicn`, `wrap '&&' 'qoderclicn' && qodercn`],
  ['cmd', `cd /d "C:\\d" && qoderclicn`, `cd /d "C:\\d" && qodercn`],
  ['cmd', `wrap "&&" qoderclicn`, `wrap "&&" qoderclicn`],
  ['powershell', `Set-Location 'd;'; qoderclicn`, `Set-Location 'd;'; qodercn`],
  ['powershell', `Set-Location d; wrap 'a;' qoderclicn`, `Set-Location d; wrap 'a;' qoderclicn`],
  ['powershell', 'Set-Location d; wrap a`; qoderclicn', 'Set-Location d; wrap a`; qoderclicn']
])('replaces only the executable: %s %s', async (shell, command, expected) => {
  const resolved = await resolveQoderTerminalCommand(
    { launchAgent: 'qoder-cn', command },
    { shell },
    async () => new Set(['qodercn'])
  )
  expect(resolved.command).toBe(expected)
})
