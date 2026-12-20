import { describe, expect, it } from 'vitest'
import { resolveAgentLaunchCommand } from '../../../agent-launch/startup/tui-agent-launch-command'
import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import { sleepingAgentLaunchConfigBaseSchema } from '../../../workspace-session/workspace-session-sleeping-agents'
import { buildSleepingAgentLaunchConfig, withLaunchModelArgs } from './sleeping-agent-launch-config'

/** The recipe as a launch records it and the stored session reads it back. */
function storedRecipe(args: {
  agent?: TuiAgent
  override?: string
  shell?: 'posix' | 'cmd'
  agentArgs: string
  model: string
}): ReturnType<typeof buildSleepingAgentLaunchConfig> {
  const agent = args.agent ?? 'codex'
  const resolved = resolveAgentLaunchCommand({
    agent,
    cmdOverrides: args.override ? { [agent]: args.override } : {},
    platform: args.shell === 'cmd' ? 'win32' : 'linux',
    shell: args.shell ?? 'posix',
    agentArgs: args.agentArgs,
    sessionOptions: { model: args.model }
  })
  if (!resolved.ok) {
    throw new Error(resolved.error)
  }
  const recipe = buildSleepingAgentLaunchConfig({ ...resolved.resumeLaunch })
  return sleepingAgentLaunchConfigBaseSchema.parse(JSON.parse(JSON.stringify(recipe)))
}

describe('a pane restart resumes with the model the launch placed', () => {
  it('keeps the model through the stored session, once', () => {
    const recipe = storedRecipe({ agentArgs: '--full-auto', model: 'gpt-5.4' })
    // A plain Codex resume still leaves the model out.
    expect(recipe.agentCommand).not.toContain('gpt-5.4')
    const restarted = withLaunchModelArgs(recipe)
    expect(restarted?.agentCommand).toBe(`${recipe.agentCommand} '-m' 'gpt-5.4'`)
    expect(withLaunchModelArgs(restarted)).toBe(restarted)
  })

  it("puts it before the agent's --, past a wrapper's quoted one", () => {
    const recipe = storedRecipe({
      override: "env '--' codex",
      agentArgs: '--full-auto -- "fix it"',
      model: 'gpt-5.4'
    })
    expect(withLaunchModelArgs(recipe)?.agentCommand).toBe(
      "env '--' codex '--full-auto' '-m' 'gpt-5.4' '--' 'fix it'"
    )
  })

  it('reads an option value of -- as a value, not the terminator', () => {
    const recipe = storedRecipe({
      agent: 'pi',
      agentArgs: '--system-prompt "--" -- "fix it"',
      model: 'sonnet'
    })
    const restarted = withLaunchModelArgs(recipe)?.agentCommand ?? ''
    expect(restarted).toContain("'--system-prompt' '--' '--model' 'sonnet' '--' 'fix it'")
  })

  it('quotes and places it as cmd records the launch', () => {
    const recipe = storedRecipe({
      shell: 'cmd',
      agentArgs: '--full-auto -- "fix it"',
      model: 'gpt-5.4'
    })
    expect(withLaunchModelArgs(recipe)?.agentCommand).toBe(
      'codex "--full-auto" "-m" "gpt-5.4" "--" "fix it"'
    )
  })

  it('leaves the model out of a record without the placed command, or whose command changed since', () => {
    const recipe = storedRecipe({ agentArgs: '--full-auto', model: 'gpt-5.4' })
    const { launchModelCommand: _placed, ...older } = recipe
    expect(withLaunchModelArgs(older)).toBe(older)
    const changed = { ...recipe, agentCommand: 'codex' }
    expect(withLaunchModelArgs(changed)).toBe(changed)
  })
})
