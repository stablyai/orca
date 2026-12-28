import { describe, expect, it } from 'vitest'
import { agentSessionRecordedOnAnotherOs } from './agent-resume-recorded-os'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'

const claudeIn = (cwd: string) => ({ key: 'session_id', id: 's-1', cwd }) as const

describe('resuming a chat after its project runtime flipped', () => {
  it('refuses a WSL-started chat in a Windows pane instead of typing a broken resume', () => {
    for (const shell of ['powershell', 'cmd', 'posix'] as const) {
      expect(
        buildAgentResumeStartupPlan({
          agent: 'claude',
          providerSession: claudeIn('/mnt/c/repo'),
          cmdOverrides: {},
          platform: 'win32',
          shell,
          launchCwd: 'C:\\repo'
        })
      ).toBeNull()
    }
  })

  it('refuses a Windows-started chat in a WSL pane', () => {
    for (const cwd of ['C:\\repo', '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo']) {
      expect(
        buildAgentResumeStartupPlan({
          agent: 'claude',
          providerSession: claudeIn(cwd),
          cmdOverrides: {},
          platform: 'linux',
          shell: 'posix',
          launchCwd: 'C:\\repo'
        })
      ).toBeNull()
    }
  })

  it('still resumes a chat on the OS that recorded it', () => {
    const windows = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession: claudeIn('C:\\repo\\app'),
      cmdOverrides: {},
      platform: 'win32',
      shell: 'powershell',
      launchCwd: 'C:\\repo'
    })
    expect(windows!.launchCommand).toContain("Set-Location -LiteralPath 'C:\\repo\\app'")
    const wsl = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession: claudeIn('/mnt/c/repo/app'),
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      launchCwd: 'C:\\repo'
    })
    expect(wsl!.launchCommand).toMatch(/^cd '\/mnt\/c\/repo\/app' && /)
    // Git Bash reports a native Windows agent's folder in MSYS form.
    expect(
      buildAgentResumeStartupPlan({
        agent: 'claude',
        providerSession: claudeIn('/c/repo'),
        cmdOverrides: {},
        platform: 'win32',
        shell: 'posix',
        launchCwd: 'C:\\repo'
      })
    ).not.toBeNull()
  })
})

describe('judging the recorded OS by transcript when no folder was recorded', () => {
  it.each([
    '\\\\server\\share\\.claude\\s-1.jsonl',
    '/C:/Users/me/.claude/projects/C--repo/s-1.jsonl'
  ])('refuses a Windows transcript spelling on Linux: %s', (transcriptPath) => {
    expect(agentSessionRecordedOnAnotherOs({ transcriptPath }, 'linux')).toBe(true)
  })

  it('refuses a Windows transcript in a WSL pane', () => {
    expect(
      buildAgentResumeStartupPlan({
        agent: 'claude',
        providerSession: {
          key: 'session_id',
          id: 's-1',
          transcriptPath: 'C:\\Users\\me\\.claude\\projects\\C--repo\\s-1.jsonl'
        },
        cmdOverrides: {},
        platform: 'linux',
        shell: 'posix'
      })
    ).toBeNull()
  })
})

describe('a recorded folder outranks the transcript location', () => {
  const plan = (platform: 'win32' | 'linux', cwd: string, transcriptPath: string) =>
    buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 's-1', cwd, transcriptPath },
      cmdOverrides: {},
      platform,
      shell: platform === 'win32' ? 'powershell' : 'posix'
    })

  it('resumes a WSL chat whose transcript sits in a shared Windows config dir', () => {
    expect(
      plan('linux', '/mnt/c/repo', 'C:\\Users\\me\\.claude\\projects\\-mnt-c-repo\\s-1.jsonl')
    ).not.toBeNull()
  })

  it('resumes a Windows chat whose transcript sits under a WSL path', () => {
    expect(
      plan('win32', 'C:\\repo', '\\\\wsl.localhost\\Ubuntu\\home\\me\\.claude\\s-1.jsonl')
    ).not.toBeNull()
  })
})

describe('agents that open their session by path, on Windows', () => {
  const open = (agent: 'pi' | 'prime-agent' | 'omp', transcriptPath: string) =>
    buildAgentResumeStartupPlan({
      agent,
      providerSession: { key: 'session_id', id: 's-1', transcriptPath },
      cmdOverrides: {},
      platform: 'win32',
      shell: 'powershell'
    })

  it.each(['pi', 'prime-agent', 'omp'] as const)(
    'refuses a %s Linux session path PowerShell cannot open',
    (agent) => {
      expect(open(agent, '/home/me/.pi/sessions/s-1.jsonl')).toBeNull()
    }
  )

  it.each(['pi', 'prime-agent', 'omp'] as const)(
    'opens a %s session by drive path or WSL share',
    (agent) => {
      expect(open(agent, 'C:\\Users\\me\\.pi\\sessions\\s-1.jsonl')).not.toBeNull()
      expect(open(agent, '\\\\wsl.localhost\\Ubuntu\\home\\me\\.pi\\s-1.jsonl')).not.toBeNull()
    }
  )
})
