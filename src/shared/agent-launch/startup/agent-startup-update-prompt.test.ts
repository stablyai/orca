import { expect, it } from 'vitest'
import { withStartupUpdatePromptSuppressionEnv } from './agent-startup-update-prompt'
import { buildAgentStartupPlan } from './tui-agent-startup'
import { buildAgentResumeStartupPlan } from './tui-agent-resume-startup'

const launchEnvs = (agentEnv: Record<string, string>) => {
  const launch = { agent: 'claude', cmdOverrides: {}, platform: 'linux', agentEnv } as const
  return [
    buildAgentStartupPlan({ ...launch, prompt: 'hi', suppressStartupUpdatePrompt: true })?.env,
    buildAgentResumeStartupPlan({ ...launch, providerSession: { key: 'session_id', id: 's-1' } })
      ?.env,
    withStartupUpdatePromptSuppressionEnv('claude', agentEnv)
  ]
}

it('keeps Claude plugin updates on while its own updater stays off', () => {
  for (const env of launchEnvs({ DISABLE_UPDATES: '0' })) {
    expect(env).toMatchObject({ DISABLE_AUTOUPDATER: '1', FORCE_AUTOUPDATE_PLUGINS: '1' })
  }
})

it.each<Record<string, string>>([
  { DISABLE_AUTOUPDATER: '1' },
  { disable_updates: '1' },
  { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: 'true' }
])('never forces plugin updates on when the launch turns updates off: %o', (agentEnv) => {
  for (const env of launchEnvs(agentEnv)) {
    expect(env).toMatchObject(agentEnv)
    expect(env).not.toHaveProperty('FORCE_AUTOUPDATE_PLUGINS')
  }
})

it("keeps the launch's own plugin update choice", () => {
  for (const env of launchEnvs({ FORCE_AUTOUPDATE_PLUGINS: '0' })) {
    expect(env).toMatchObject({ FORCE_AUTOUPDATE_PLUGINS: '0' })
  }
})
