import { expect, it } from 'vitest'
import { getAgentResumeArgv } from './agent-resume-argv'
import { buildAgentResumeLaunchCommand } from './agent-resume-launch-command'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'
import { buildAgentStartupPlan } from './tui-agent-startup'

it('passes flag-like Polytoken prompts as a single literal value', () => {
  const plan = buildAgentStartupPlan({
    agent: 'polytoken',
    prompt: '--help $(date)',
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix'
  })
  expect(plan?.launchCommand).toBe("polytoken new --prompt='--help $(date)'")
  expect(plan?.followupPrompt).toBeNull()
})

it('adds new to a Settings executable path without treating global option values as commands', () => {
  const command = "'/opt/my app/polytoken-dev' --working-dir 'new'"
  const plan = buildAgentStartupPlan({
    agent: 'polytoken',
    prompt: 'hello',
    platform: 'linux',
    cmdOverrides: { polytoken: command }
  })
  expect(plan?.launchCommand).toBe(`${command} new --prompt='hello'`)
})

it('keeps the configured PATH executable for both fresh and saved sessions', () => {
  const cmdOverrides = { polytoken: 'polytoken-dev' }
  const launch = buildAgentStartupPlan({
    agent: 'polytoken',
    platform: 'linux',
    prompt: 'hello',
    cmdOverrides
  })
  expect(launch?.launchCommand).toBe("polytoken-dev new --prompt='hello'")
  const resume = (agentCommand?: string) =>
    buildAgentResumeStartupPlan({
      agent: 'polytoken',
      platform: 'linux',
      providerSession: { key: 'session_id', id: 'saved' },
      cmdOverrides: agentCommand ? { polytoken: 'replacement' } : cmdOverrides,
      agentCommand
    })?.launchCommand
  expect(launch?.launchConfig?.agentCommand).toBe('polytoken-dev new')
  expect(resume()).toBe("polytoken-dev continue 'saved'")
  expect(resume(launch?.launchConfig?.agentCommand)).toBe("polytoken-dev continue 'saved'")
  expect(resume('cd /tmp && A=b my-agent')).toBe("cd /tmp && A=b my-agent continue 'saved'")
  expect(resume('echo polytoken new; false')).toBeUndefined()
  expect(resume('my-agent new && false')).toBeUndefined()
})

it('replaces the Polytoken session command without replaying launch-only options or a stale id', () => {
  const argv = getAgentResumeArgv('polytoken', { key: 'session_id', id: 'new-id' })
  expect(argv).toEqual(['polytoken', 'continue', 'new-id'])
  const resume = (base: string) =>
    buildAgentResumeLaunchCommand('polytoken', base, argv ?? [], 'posix')
  const prefix = "A=b '/opt/my app/polytoken' --working-dir 'new'"
  expect(resume(`${prefix} new --model a --prompt='stale' --sessions-dir '/a b'`)).toBe(
    `${prefix} continue 'new-id' --sessions-dir '/a b'`
  )
  expect(resume('polytoken attach old-id')).toBe("polytoken continue 'new-id'")
  expect(resume("'/opt/agent dir/custom-cli' new --sessions-dir /sessions --prompt old")).toBe(
    "'/opt/agent dir/custom-cli' continue 'new-id' --sessions-dir /sessions"
  )
  expect(resume('echo polytoken new; false')).toBeUndefined()
  expect(resume('unconfigured new')).toBeUndefined()
  expect(resume('polytoken new --sessions-dir')).toBeUndefined()
})
