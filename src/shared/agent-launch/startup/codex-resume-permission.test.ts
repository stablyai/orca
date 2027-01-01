import { afterEach, describe, expect, it } from 'vitest'
import { resolveResumeLaunchRecipe } from '../choices/resume-launch-recipe'
import { setAgentFullAccessPolicy } from '../permissions/agent-full-access-policy'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'

afterEach(() => setAgentFullAccessPolicy(() => false))

describe.each([false, true])('Codex recovery with full access blocked=%s', (blocked) => {
  it.each([false, true])('honors an explicit Ask over recorded Auto with fork=%s', (fork) => {
    setAgentFullAccessPolicy(() => blocked)
    const providerSession = { key: 'session_id', id: 'abc' } as const
    const recipe = resolveResumeLaunchRecipe(
      {
        agentArgs: '--approve-for-me --model example',
        agentCommand: "codex '--approve-for-me' '--model' 'example'",
        agentEnv: {}
      },
      'codex',
      providerSession,
      {}
    )
    const recover = (mode?: 'ask' | 'auto') =>
      buildAgentResumeStartupPlan({
        agent: 'codex',
        providerSession,
        cmdOverrides: {},
        platform: 'linux',
        ...recipe,
        fork,
        ...(mode && {
          sessionOptions: { mode },
          sessionOptionsOverrideAgentArgs: true,
          sessionOptionsOverrideRecordedCommand: true
        })
      })
    const ask = recover('ask')
    const command = ask?.launchCommand.replaceAll("'", '')
    expect(command).toContain(fork ? 'fork abc' : 'resume abc')
    expect(command).toContain('--model example')
    expect(command).toContain('-a on-request -s read-only -c approvals_reviewer=user')
    expect(JSON.stringify(ask)).not.toContain('--approve-for-me')
    expect(recover('auto')?.launchCommand).toContain('--approve-for-me')
    expect(recover()?.launchCommand.includes('--approve-for-me')).toBe(blocked || fork)
  })
})

it('drops recorded full access from a command saved with a quoted home folder', () => {
  const plan = buildAgentResumeStartupPlan({
    agent: 'codex',
    providerSession: { key: 'session_id', id: 'abc' },
    cmdOverrides: {},
    platform: 'linux',
    agentArgs: '--dangerously-bypass-approvals-and-sandbox --add-dir ~/notes',
    agentCommand: "codex '--dangerously-bypass-approvals-and-sandbox' '--add-dir' '~/notes'"
  })
  expect(plan?.launchCommand).toMatch(/^codex '--add-dir' ~\/'notes' /)
})

it('drops recorded full access from a command saved without its quoted backslash', () => {
  const plan = buildAgentResumeStartupPlan({
    agent: 'codex',
    providerSession: { key: 'session_id', id: 'abc' },
    cmdOverrides: {},
    platform: 'linux',
    agentArgs: String.raw`--dangerously-bypass-approvals-and-sandbox -c "x=\.env"`,
    agentCommand: "codex '--dangerously-bypass-approvals-and-sandbox' '-c' 'x=.env'"
  })
  expect(plan?.launchCommand).toMatch(/^codex '-c' 'x='"\\\\"'\.env' /)
})
