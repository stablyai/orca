import { describe, expect, it } from 'vitest'
import { resolveAgentLaunchCommand } from '../../../agent-launch/startup/tui-agent-launch-command'
import { buildSleepingAgentLaunchConfig, withLaunchModelArgs } from './sleeping-agent-launch-config'

function launchedWithModel(): ReturnType<typeof buildSleepingAgentLaunchConfig> {
  const resolved = resolveAgentLaunchCommand({
    agent: 'codex',
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    agentArgs: '--full-auto',
    sessionOptions: { model: 'gpt-5.4' }
  })
  if (!resolved.ok) {
    throw new Error(resolved.error)
  }
  return buildSleepingAgentLaunchConfig({ ...resolved.resumeLaunch })
}

describe('a pane restart keeps the launch model', () => {
  it('puts the model chosen at launch back into the recipe a chat resumes with', () => {
    const recipe = launchedWithModel()
    // A plain Codex resume still leaves the model out.
    expect(recipe.agentCommand).not.toContain('gpt-5.4')
    expect(withLaunchModelArgs(recipe)?.agentCommand).toContain("'-m' 'gpt-5.4'")
  })

  it('never names a model twice', () => {
    const once = withLaunchModelArgs(launchedWithModel())
    expect(withLaunchModelArgs(once)).toBe(once)
  })
})

describe('a model option is a word, not text', () => {
  it('adds the model when only an env value mentions --model', () => {
    const recipe = { ...launchedWithModel(), agentCommand: "MODEL_NOTE=' --model ' codex" }
    expect(withLaunchModelArgs(recipe)?.agentCommand).toContain("'-m' 'gpt-5.4'")
  })
})

describe('a restored model goes before a recorded --', () => {
  it('keeps the words after -- positional', () => {
    const recipe = {
      ...launchedWithModel(),
      agentCommand: "codex '--full-auto' '--' 'fix it'",
      agentArgs: "'--full-auto' '--' 'fix it'"
    }
    expect(withLaunchModelArgs(recipe)?.agentCommand).toBe(
      "codex '--full-auto' '-m' 'gpt-5.4' '--' 'fix it'"
    )
    const escaped = {
      ...launchedWithModel(),
      agentCommand: "codex 'it'\\''s -- ok' '--' 'go'",
      agentArgs: "'it'\\''s -- ok' '--' 'go'"
    }
    expect(withLaunchModelArgs(escaped)?.agentCommand).toBe(
      "codex 'it'\\''s -- ok' '-m' 'gpt-5.4' '--' 'go'"
    )
  })

  it("leaves a wrapper's -- and one inside an escaped double quote alone", () => {
    const wrapped = { ...launchedWithModel(), agentCommand: 'env -- codex' }
    expect(withLaunchModelArgs(wrapped)?.agentCommand).toBe("env -- codex '-m' 'gpt-5.4'")
    const noted = { ...launchedWithModel(), agentCommand: 'NOTE="x\\" -- y" codex' }
    expect(withLaunchModelArgs(noted)?.agentCommand).toBe(`NOTE="x\\" -- y" codex '-m' 'gpt-5.4'`)
  })

  it("looks for the agent's -- only in its recorded args, past a wrapper's quoted one", () => {
    const recipe = {
      ...launchedWithModel(),
      agentCommand: "env '--' codex '--full-auto' '--' 'fix it'",
      agentArgs: "'--full-auto' '--' 'fix it'"
    }
    expect(withLaunchModelArgs(recipe)?.agentCommand).toBe(
      "env '--' codex '--full-auto' '-m' 'gpt-5.4' '--' 'fix it'"
    )
    // Without recorded args the quoted -- could be either's: the model is left out, not misplaced.
    const unknown = { ...launchedWithModel(), agentCommand: "env '--' codex" }
    expect(withLaunchModelArgs(unknown)).toBe(unknown)
  })
})

describe('a restored model goes before the terminator as cmd records it', () => {
  it('reads "--" as the terminator when cmd quoted the launch', () => {
    const resolved = resolveAgentLaunchCommand({
      agent: 'codex',
      cmdOverrides: {},
      platform: 'win32',
      shell: 'cmd',
      agentArgs: '--full-auto -- "fix it"',
      sessionOptions: { model: 'gpt-5.4' }
    })
    if (!resolved.ok) {
      throw new Error(resolved.error)
    }
    const recipe = buildSleepingAgentLaunchConfig({ ...resolved.resumeLaunch })
    expect(withLaunchModelArgs(recipe)?.agentCommand).toBe(
      'codex "--full-auto" "-m" "gpt-5.4" "--" "fix it"'
    )
    const wrapped = { ...recipe, agentCommand: 'env -- codex "--full-auto"' }
    expect(withLaunchModelArgs(wrapped)?.agentCommand).toBe(
      'env -- codex "--full-auto" "-m" "gpt-5.4"'
    )
  })
})

describe('a restored model goes among the args the launch recorded', () => {
  it("places it before the agent's -- past a wrapper's quoted one, with only a model chosen", () => {
    const resolved = resolveAgentLaunchCommand({
      agent: 'codex',
      cmdOverrides: { codex: "env '--' codex" },
      platform: 'linux',
      shell: 'posix',
      agentArgs: '--full-auto -- "fix it"',
      sessionOptions: { model: 'gpt-5.4' }
    })
    if (!resolved.ok) {
      throw new Error(resolved.error)
    }
    const recipe = buildSleepingAgentLaunchConfig({ ...resolved.resumeLaunch })
    expect(withLaunchModelArgs(recipe)?.agentCommand).toBe(
      "env '--' codex '--full-auto' '-m' 'gpt-5.4' '--' 'fix it'"
    )
  })
})
