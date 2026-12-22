import { describe, expect, it } from 'vitest'
import { resolveAgentLaunchCommand } from '../../../agent-launch/startup/tui-agent-launch-command'
import { buildSleepingAgentLaunchConfig, withLaunchModelArgs } from './sleeping-agent-launch-config'

function launchedWithModel(): ReturnType<typeof buildSleepingAgentLaunchConfig> {
  const resolved = resolveAgentLaunchCommand({
    agent: 'codex',
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    agentArgs: '',
    sessionOptions: { model: 'gpt-5.5' }
  })
  if (!resolved.ok) {
    throw new Error(resolved.error)
  }
  return buildSleepingAgentLaunchConfig({ ...resolved.resumeLaunch })
}

describe('a pane restart keeps the launch model', () => {
  it('puts the model chosen at launch back into the recipe a chat resumes with', () => {
    const recipe = launchedWithModel()
    // A plain resume still leaves the model out, as it always has.
    expect(recipe.agentCommand).not.toContain('gpt-5.5')
    expect(withLaunchModelArgs(recipe)?.agentCommand).toContain("'-m' 'gpt-5.5'")
  })

  it('reads model options, not text inside another option value', () => {
    const recipe = {
      agentArgs: `-c 'developer_instructions="Prefer --model aliases"'`,
      agentEnv: {},
      launchModelArgs: "'-m' 'gpt-5.5'"
    }
    expect(withLaunchModelArgs(recipe)?.agentArgs).toContain("'-m' 'gpt-5.5'")
  })

  it('never names a model twice', () => {
    const once = withLaunchModelArgs(launchedWithModel())
    expect(withLaunchModelArgs(once)).toBe(once)
  })
})
