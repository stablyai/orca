import { expect, it } from 'vitest'
import { buildAgentResumeStartupPlan } from '../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import { droppedCodexResumeAgentCommand, resolveCodexResumeLaunch } from './codex-resume'

it('saves a dropped PowerShell resume without the call operator so a posix shell resumes it', async () => {
  const codex = '"C:\\Program Files\\Codex\\codex.exe"'
  const resume = (shell: 'powershell' | 'posix', id: string, agentCommand?: string) =>
    buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id },
      cmdOverrides: { codex },
      platform: 'win32',
      shell,
      agentCommand
    })?.launchCommand
  const providerSession = { key: 'session_id' as const, id: 'old-session' }
  const powershellLine = resume('powershell', providerSession.id) ?? ''
  expect(powershellLine.startsWith(`& ${codex} `)).toBe(true)

  const launch = await resolveCodexResumeLaunch(powershellLine, {
    providerSession,
    preparation: Promise.resolve({ outcome: 'fresh', claimedCodexProvenance: true })
  })
  expect(launch.droppedResumeArgv).toBe(true)
  const saved = droppedCodexResumeAgentCommand(launch)
  expect(saved).toBe(`${codex} '-c' 'check_for_update_on_startup=false'`)

  expect(resume('posix', 'new-session', saved)).toBe(
    `${saved} '-c' 'check_for_update_on_startup=false' 'resume' 'new-session'`
  )
})
