import { expect, it } from 'vitest'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'
import { localAgentHostPlatform } from './agent-launch-runtime'

it('resumes a WSL chat from a local Windows pane whose spawn shell is WSL', () => {
  for (const spawnShell of ['wsl.exe', 'C:\\Windows\\System32\\bash.exe']) {
    const plan = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 's-1', cwd: '/home/me/repo' },
      cmdOverrides: {},
      platform: 'win32',
      agentHostPlatform: localAgentHostPlatform('win32', spawnShell),
      shell: 'posix'
    })
    expect(plan!.launchCommand).toContain("'--resume' 's-1'")
  }
  expect(localAgentHostPlatform('win32', 'powershell.exe')).toBe('win32')
  expect(localAgentHostPlatform('darwin', 'bash')).toBe('darwin')
})
