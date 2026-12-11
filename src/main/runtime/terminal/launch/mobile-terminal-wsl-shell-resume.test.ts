import { describe, expect, it } from 'vitest'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { OrcaRuntimeService } from '../../orca-runtime'

const WORKSPACE: TerminalWorkspaceLaunchScope = {
  id: 'folder',
  path: 'C:\\repo',
  connectionId: null,
  repo: null,
  folderWorkspace: null
}

/** A local Windows pane with no project runtime, so its own shell setting decides where it runs. */
class LocalWindowsPaneRuntime extends OrcaRuntimeService {
  constructor(private readonly paneShell: string) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume reads only getSettings().
    super({ getSettings: () => ({ agentCmdOverrides: {} }) } as never)
    this.resolveAgentLaunchRuntime = () => ({
      platform: 'win32',
      pty: { shellOverride: this.paneShell, terminalWindowsWslDistro: null }
    })
  }

  resume(cwd: string) {
    return this.resolveMobileSessionResumeCommand(WORKSPACE, {
      agent: 'claude',
      providerSession: { key: 'session_id', id: 's-1', cwd }
    })
  }
}

describe('main resume in a local Windows pane keyed on its shell', () => {
  it('resumes WSL chats when the pane shell is WSL', () => {
    for (const cwd of ['/mnt/c/repo', '/home/me/repo']) {
      expect(new LocalWindowsPaneRuntime('wsl.exe').resume(cwd)?.command).toContain("'--resume'")
    }
  })

  it('resumes a Git Bash chat and refuses a WSL chat under PowerShell', () => {
    expect(new LocalWindowsPaneRuntime('git-bash').resume('/c/repo')?.command).toContain(
      "'--resume'"
    )
    for (const shell of ['bash.exe', 'C:\\Program Files\\Git\\bin\\bash.exe']) {
      expect(new LocalWindowsPaneRuntime(shell).resume('C:\\repo')?.command).toContain("'--resume'")
    }
    expect(new LocalWindowsPaneRuntime('powershell.exe').resume('/home/me/repo')).toBeNull()
  })
})
