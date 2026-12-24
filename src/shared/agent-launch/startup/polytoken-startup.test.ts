import { expect, it } from 'vitest'
import { getAgentResumeArgv } from './agent-resume-argv'
import { buildAgentResumeLaunchCommand } from './agent-resume-launch-command'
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
  expect(resume('polytoken new --sessions-dir')).toBeUndefined()
})
