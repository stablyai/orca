import { describe, expect, it } from 'vitest'
import { resolveAgentLaunchCommand } from '../../../agent-launch/startup/tui-agent-launch-command'
import { buildAgentStartupPlan } from '../../../agent-launch/startup/tui-agent-startup'
import { buildAgentResumeStartupPlan } from '../../../agent-launch/startup/tui-agent-resume-startup'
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
  // As a launch records it: the caller's own args, unless the launch rendered its own.
  const recipe = buildSleepingAgentLaunchConfig({
    agentArgs: args.agentArgs,
    ...resolved.resumeLaunch
  })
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

  it('restores the model when an option value only reads like a model option', () => {
    const recipe = storedRecipe({
      agent: 'pi',
      agentArgs: '--system-prompt "--model=haiku"',
      model: 'anthropic/claude-sonnet-4-5'
    })
    expect(withLaunchModelArgs(recipe)?.agentCommand).toContain(
      "'--model' 'anthropic/claude-sonnet-4-5'"
    )
  })

  it("restores the model when -m is only a positional after the agent's --", () => {
    const recipe = storedRecipe({ agentArgs: '-- -m haiku', model: 'gpt-5.4' })
    expect(withLaunchModelArgs(recipe)?.agentCommand).toBe("codex '-m' 'gpt-5.4' '--' '-m' 'haiku'")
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

describe("a restart with the launch model resumes with the thread's own permissions", () => {
  const resume = (recipe: { agentArgs: string; agentCommand?: string }) =>
    buildAgentResumeStartupPlan({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'thread-1' },
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      agentArgs: recipe.agentArgs,
      agentCommand: recipe.agentCommand
    })!.launchCommand

  const tail =
    "'-c' 'disable_paste_burst=true' '-c' 'check_for_update_on_startup=false' 'resume' 'thread-1'"
  // Orca's own bypass flag yields to the thread's saved permissions; a user's --full-auto stays, as on any resume.
  it.each([
    ['--full-auto', `codex '--full-auto' '-m' 'gpt-5.4' ${tail}`],
    ['--dangerously-bypass-approvals-and-sandbox', `codex '-m' 'gpt-5.4' ${tail}`]
  ])(
    'resumes a launch with %s and a model as a plain resume does, plus the model',
    (permission, expected) => {
      const launched = buildAgentStartupPlan({
        agent: 'codex',
        prompt: '',
        allowEmptyPromptLaunch: true,
        cmdOverrides: {},
        platform: 'linux',
        shell: 'posix',
        agentArgs: permission,
        sessionOptions: { model: 'gpt-5.4' }
      })
      const stored = sleepingAgentLaunchConfigBaseSchema.parse(
        JSON.parse(JSON.stringify(launched!.launchConfig))
      )
      expect(resume(withLaunchModelArgs(stored)!)).toBe(expected)
    }
  )
})

describe('a model too long to record is left out, not the recipe', () => {
  it('stores the rest of a launch whose placed command would pass the cap', () => {
    const recipe = storedRecipe({ agentArgs: `-- "${'x'.repeat(32 * 1024)}"`, model: 'gpt-5.4' })
    expect(recipe.agentCommand).toContain('x'.repeat(32 * 1024))
    expect(recipe.launchModelCommand).toBeUndefined()
    expect(withLaunchModelArgs(recipe)).toBe(recipe)
  })
})
