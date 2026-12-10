import { describe, expect, it, vi } from 'vitest'
import { buildAgentResumeStartupPlan } from '../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import type { ClaudeResumeFolder } from '../../../../shared/agent-launch/startup/claude-resume-folder'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/orca-agent-teams-plan-test' } }))

const { buildRuntimeAgentTeamsLaunchPlan } = await import('./agent-teams-launch-plan')

describe('buildRuntimeAgentTeamsLaunchPlan', () => {
  it('keeps an --account leader on in-process teammates instead of host-account panes', async () => {
    const createTeamEnv = vi.fn(() => ({ ORCA_AGENT_TEAMS_TEAM_ID: 'team-1' }))

    const result = await buildRuntimeAgentTeamsLaunchPlan({
      launch: { command: 'claude', claudeAccountId: 'acct-b' },
      claudeAgentTeamsMode: 'native-panes-shim',
      baseEnv: { ORCA_AGENT_TEAMS_SHIM_BIN: '/usr/local/bin/orca' },
      adoptedBeforeLaunch: false,
      createTeamEnv
    })

    expect(createTeamEnv).not.toHaveBeenCalled()
    expect(result.plan?.command).toContain('--teammate-mode in-process')
    expect(result.plan?.env).toEqual({ CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' })
  })

  it.each<[ClaudeResumeFolder, string]>([
    [
      { kind: 'config-dir', configDir: "/opt/a's claude" },
      `CLAUDE_CONFIG_DIR='/opt/a'"'"'s claude' `
    ],
    [{ kind: 'system-default' }, 'ORCA_CLAUDE_PROFILE_POINTER=/dev/null ']
  ])('keeps Agent Teams on a resume run in %j', async (folder, prefix) => {
    const resume = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 's-1' },
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      agentCommand: 'claude --teammate-mode in-process',
      claudeResumeFolder: folder,
      typedLineShell: 'bash'
    })!
    expect(resume.launchCommand).toBe(`${prefix}claude --teammate-mode in-process '--resume' 's-1'`)

    const { plan } = await buildRuntimeAgentTeamsLaunchPlan({
      launch: { launchConfig: resume.launchConfig, command: resume.launchCommand },
      baseEnv: {},
      adoptedBeforeLaunch: false,
      createTeamEnv: () => ({})
    })
    expect(plan).toEqual({
      command: resume.launchCommand,
      env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' }
    })
  })
})
