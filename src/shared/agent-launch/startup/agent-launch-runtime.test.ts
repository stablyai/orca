import { expect, it } from 'vitest'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'
import { localAgentHostPlatform } from './agent-launch-runtime'

function resumeIn(spawnShell: string, cwd: string) {
  return buildAgentResumeStartupPlan({
    agent: 'claude',
    providerSession: { key: 'session_id', id: 's-1', cwd },
    cmdOverrides: {},
    platform: 'win32',
    agentHostPlatform: localAgentHostPlatform('win32', spawnShell),
    shell: 'posix'
  })
}

it('resumes a WSL chat from a local Windows pane whose spawn shell is wsl.exe', () => {
  for (const cwd of ['/mnt/c/repo', '/home/me/repo']) {
    expect(resumeIn('wsl.exe', cwd)!.launchCommand).toContain("'--resume' 's-1'")
  }
  expect(localAgentHostPlatform('win32', 'powershell.exe')).toBe('win32')
  expect(localAgentHostPlatform('darwin', 'bash')).toBe('darwin')
})

it('gives a bash pane no verdict, since bash may be Git Bash', () => {
  for (const shell of ['bash.exe', 'bash', 'C:\\Program Files\\Git\\bin\\bash.exe']) {
    expect(localAgentHostPlatform('win32', shell)).toBeNull()
    expect(resumeIn(shell, 'C:\\repo')!.launchCommand).toContain("'--resume' 's-1'")
  }
})
