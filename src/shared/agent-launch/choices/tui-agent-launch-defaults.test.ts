import { describe, expect, it } from 'vitest'
import { resolvedTuiAgentArgsBypassPermissions } from './tui-agent-launch-defaults'

describe('resolvedTuiAgentArgsBypassPermissions', () => {
  it('detects full-access bypass on Windows PowerShell with trailing backslashes', () => {
    const quotedPathSettings = {
      agentPermissionDefault: 'full-access' as const,
      agentDefaultArgs: {
        codex: '--add-dir "C:\\Users\\alice\\repo\\"',
        claude: '--add-dir "C:\\Users\\alice\\repo\\"'
      }
    }
    const barePathSettings = {
      agentPermissionDefault: 'full-access' as const,
      agentDefaultArgs: {
        codex: '--add-dir C:\\Users\\alice\\repo\\'
      }
    }

    expect(resolvedTuiAgentArgsBypassPermissions('codex', quotedPathSettings, 'win32')).toBe(true)
    expect(resolvedTuiAgentArgsBypassPermissions('claude', quotedPathSettings, 'win32')).toBe(true)
    expect(resolvedTuiAgentArgsBypassPermissions('codex', barePathSettings, 'win32')).toBe(true)
  })

  it('detects full-access bypass on Windows cmd.exe with trailing backslashes', () => {
    const settings = {
      agentPermissionDefault: 'full-access' as const,
      terminalWindowsShell: 'cmd.exe',
      agentDefaultArgs: {
        codex: '--add-dir C:\\Users\\alice\\repo\\'
      }
    }

    expect(resolvedTuiAgentArgsBypassPermissions('codex', settings, 'win32')).toBe(true)
  })

  it('returns false on Windows when permission mode is own and args have no bypass flag', () => {
    const settings = {
      agentPermissionDefault: 'own' as const,
      agentDefaultArgs: {
        codex: '--add-dir "C:\\Users\\alice\\repo\\"'
      }
    }

    expect(resolvedTuiAgentArgsBypassPermissions('codex', settings, 'win32')).toBe(false)
  })

  it('preserves POSIX behavior on Linux and Windows Git Bash', () => {
    const fullAccessSettings = {
      agentPermissionDefault: 'full-access' as const,
      terminalWindowsShell: 'git-bash',
      agentDefaultArgs: {
        codex: "--add-dir '/tmp/repo'"
      }
    }
    const ownSettings = {
      agentPermissionDefault: 'own' as const,
      agentDefaultArgs: {
        codex: "--add-dir '/tmp/repo'"
      }
    }

    expect(resolvedTuiAgentArgsBypassPermissions('codex', fullAccessSettings, 'win32')).toBe(true)
    expect(resolvedTuiAgentArgsBypassPermissions('codex', fullAccessSettings, 'linux')).toBe(true)
    expect(resolvedTuiAgentArgsBypassPermissions('codex', ownSettings, 'linux')).toBe(false)
  })
})
