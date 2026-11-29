import { describe, expect, it } from 'vitest'
import { CLAUDE_MANAGED_HOOK_COMMAND_PATTERN } from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { wrapWindowsDirectCmdHookCommand } from '../../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import { getRemoteManagedEventCommand, getWindowsManagedLifecycleHook } from './hook-settings'

// The pane's claude shell function greps settings.json text with this pattern so it never loads Orca's hooks twice.
const detects = (command: string): boolean =>
  new RegExp(CLAUDE_MANAGED_HOOK_COMMAND_PATTERN).test(
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } }, null, 2)
  )

describe('CLAUDE_MANAGED_HOOK_COMMAND_PATTERN', () => {
  it('recognizes every command form Kairo writes for Claude', () => {
    const posix = '/home/u/.kairo/agent-hooks/kairo-claude-hook.sh'
    const nativeExe = 'C:\\Users\\u\\.kairo\\agent-hooks\\kairo-agent-hook.exe'
    const encoded = getWindowsManagedLifecycleHook(
      'C:\\Users\\Zoë & Co\\.kairo\\agent-hooks\\kairo-claude-hook.cmd'
    ).command

    expect(encoded).toMatch(/^\S+powershell\.exe -NoProfile -EncodedCommand \S+$/)
    expect(detects(encoded)).toBe(true)
    expect(detects(getRemoteManagedEventCommand('Stop', posix))).toBe(true)
    expect(detects(getRemoteManagedEventCommand('PostCompact', posix))).toBe(true)
    expect(
      detects(
        getWindowsManagedLifecycleHook('C:\\Users\\u\\.kairo\\agent-hooks\\kairo-claude-hook.cmd')
          .command
      )
    ).toBe(true)
    expect(detects(`${wrapWindowsDirectCmdHookCommand(nativeExe)} claude`)).toBe(true)
    expect(
      detects(`if "%KAIRO_AGENT_HOOK%"=="1" ${wrapWindowsDirectCmdHookCommand(nativeExe)} claude`)
    ).toBe(true)
    expect(detects(nativeExe)).toBe(true)
    expect(detects('C:\\Users\\u\\.kairo\\agent-hooks\\kairo-claude-hook.cmd')).toBe(true)
  })

  it('can be embedded in the single-quoted shell and PowerShell checks', () => {
    // The POSIX, fish and PowerShell wrappers interpolate this into single quotes; a quote splits them.
    expect(CLAUDE_MANAGED_HOOK_COMMAND_PATTERN).not.toContain("'")
  })

  it('does not claim Kairo hook commands', () => {
    expect(detects('/home/u/.orca/agent-hooks/claude-hook.sh')).toBe(false)
    expect(detects('C:\\Users\\u\\.orca\\agent-hooks\\orca-agent-hook.exe')).toBe(false)
  })

  it("leaves a user's own hooks alone", () => {
    expect(detects('/usr/local/bin/notify.sh --stop')).toBe(false)
    expect(detects('powershell.exe -NoProfile -EncodedCommand SQBuAHYAbwBrAGUA')).toBe(false)
  })
})
