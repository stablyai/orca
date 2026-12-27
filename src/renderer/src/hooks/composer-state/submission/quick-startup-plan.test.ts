import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { buildQuickComposerStartup, type QuickComposerStartupInput } from './quick-startup-plan'
import { resolveQuickCreatePromptForAgent } from './plugin-task-prompt'

function input(overrides: Partial<QuickComposerStartupInput>): QuickComposerStartupInput {
  return {
    agent: 'claude',
    prompt: '',
    draftPrompt: null,
    settings: { ...getDefaultSettings('/tmp'), agentDefaultArgs: { claude: '--model haiku' } },
    launchHost: { kind: 'known', platform: 'linux', hostKind: 'local' },
    isRemote: false,
    tabWindowsShell: undefined,
    telemetrySource: 'sidebar',
    ...overrides
  }
}

describe('buildQuickComposerStartup', () => {
  it('launches with a plugin task’s model and effort over the default arguments', () => {
    const { startupPlan } = buildQuickComposerStartup(
      input({ sessionOptionOverrides: { model: 'opus', effort: 'high' } })
    )
    expect(startupPlan?.launchCommand).toContain("'--model' 'opus'")
    expect(startupPlan?.launchCommand).not.toContain('haiku')
    expect(startupPlan?.sessionOptions).toEqual({ model: 'opus', effort: 'high' })
  })

  it('keeps the options on a launch that types a draft prompt', () => {
    const { startupPlan } = buildQuickComposerStartup(
      input({ draftPrompt: 'Implement the plan.', sessionOptionOverrides: { model: 'opus' } })
    )
    expect(startupPlan?.launchCommand).toContain("'--model' 'opus'")
    expect(startupPlan?.sessionOptions).toEqual({ model: 'opus' })
  })

  it('adds no session options when the launch names none', () => {
    const { startupPlan } = buildQuickComposerStartup(input({}))
    expect(startupPlan?.launchCommand).toContain("'--model' 'haiku'")
    expect(startupPlan?.sessionOptions).toBeUndefined()
  })
})

describe('resolveQuickCreatePromptForAgent', () => {
  it('types a plugin task’s start prompt as a draft when an agent launches', () => {
    const { draftPrompt } = resolveQuickCreatePromptForAgent(null, '', 'claude', {
      agentDraft: 'Fix the bug.'
    })
    expect(draftPrompt).toContain('Fix the bug.')
  })

  it('drops the start prompt when no agent launches', () => {
    const { draftPrompt } = resolveQuickCreatePromptForAgent(null, '', null, {
      agentDraft: 'Fix the bug.'
    })
    expect(draftPrompt).toBeNull()
  })
})
