import { expect, it } from 'vitest'
import { buildAgentResumeStartupPlan } from '../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import type { ClaudeResumeFolder } from '../../../../shared/agent-launch/startup/claude-resume-folder'
import { buildRuntimeAgentTeamsLaunchPlan } from './agent-teams-launch-plan'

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
    launchConfig: resume.launchConfig,
    command: resume.launchCommand,
    baseEnv: {},
    adoptedBeforeLaunch: false,
    createTeamEnv: () => ({})
  })
  expect(plan).toEqual({
    command: resume.launchCommand,
    env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' }
  })
})
