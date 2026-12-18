import { describe, expect, it } from 'vitest'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'
import { buildAiVaultLocalResumeStartup } from '../../ai-vault/resume/ai-vault-resume-startup'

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

  it('gives no verdict when the agent host OS is unreported', () => {
    expect(
      buildAgentResumeStartupPlan({
        agent: 'claude',
        providerSession: claudeIn('C:\\repo'),
        cmdOverrides: {},
        platform: 'linux',
        agentHostPlatform: null,
        shell: 'posix'
      })
    ).not.toBeNull()
  })
})

describe('judging the recorded OS by transcript when no folder was recorded', () => {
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

describe('transcripts that stay readable across the boundary', () => {
  it('reads a hook-spelled /C:/ transcript as Windows', () => {
    expect(
      buildAgentResumeStartupPlan({
        agent: 'claude',
        providerSession: {
          key: 'session_id',
          id: 's-1',
          transcriptPath: '/C:/Users/me/.claude/projects/C--repo/s-1.jsonl'
        },
        cmdOverrides: {},
        platform: 'win32',
        shell: 'powershell'
      })
    ).not.toBeNull()
  })

  it('opens a Pi session on a WSL share by its path from Windows', () => {
    const plan = buildAgentResumeStartupPlan({
      agent: 'pi',
      providerSession: {
        key: 'session_id',
        id: 's-1',
        transcriptPath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\.pi\\sessions\\s-1.jsonl'
      },
      cmdOverrides: {},
      platform: 'win32',
      shell: 'powershell'
    })
    expect(plan!.launchCommand).toContain(
      "'\\\\wsl.localhost\\Ubuntu\\home\\me\\.pi\\sessions\\s-1.jsonl'"
    )
    expect(plan!.launchConfig).toBeDefined()
  })
})

it('resumes an AI Vault Pi session on a WSL share by its path, with a launch record', () => {
  const startup = buildAiVaultLocalResumeStartup({
    session: {
      agent: 'pi',
      sessionId: 's-1',
      cwd: null,
      codexHome: null,
      filePath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\.pi\\sessions\\s-1.jsonl'
    },
    host: { platform: 'win32', codexHome: null, liveShell: 'powershell' },
    settings: null,
    embedCwd: false
  })
  expect(startup.command).toContain('wsl.localhost')
  expect(startup.launchConfig).toBeDefined()
})

it('launches an AI Vault Hermes row from a WSL store as before', () => {
  const startup = buildAiVaultLocalResumeStartup({
    session: {
      agent: 'hermes',
      sessionId: 's-1',
      cwd: null,
      codexHome: null,
      filePath: '/home/me/.hermes/state.db#s-1'
    },
    host: { platform: 'win32', codexHome: null, liveShell: 'powershell' },
    settings: null,
    embedCwd: false
  })
  expect(startup.launchConfig).toBeDefined()
})

describe('by-id agents recorded only by transcript', () => {
  const byId = [
    ['qwen-code', 'session_id'],
    ['qoder', 'session_id'],
    ['qoder-cn', 'session_id'],
    ['codebuddy', 'session_id'],
    ['muse', 'session_id'],
    ['antigravity', 'conversation_id']
  ] as const
  const resume = (
    agent: (typeof byId)[number][0],
    key: (typeof byId)[number][1],
    transcriptPath: string
  ) =>
    buildAgentResumeStartupPlan({
      agent,
      providerSession: { key, id: 's-1', transcriptPath },
      cmdOverrides: {},
      platform: 'win32',
      shell: 'powershell'
    })

  it.each(byId)('refuses a WSL %s chat on Windows, and resumes a Windows one', (agent, key) => {
    expect(resume(agent, key, '/home/me/.agent/sessions/s-1.jsonl')).toBeNull()
    expect(resume(agent, key, 'C:\\Users\\me\\.agent\\sessions\\s-1.jsonl')).not.toBeNull()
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
