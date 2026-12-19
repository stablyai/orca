import { describe, expect, it } from 'vitest'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { setSourceControlActionDefault } from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import { planVoiceCleanupAgentChange } from './voice-cleanup-agent-change'

function setup({
  command,
  consentAgent,
  aiCleanup,
  recipeAgent = consentAgent
}: {
  command: string
  consentAgent: 'opencode' | 'custom'
  aiCleanup: boolean
  recipeAgent?: 'opencode' | 'custom'
}) {
  const source = normalizeSourceControlAiSettings(undefined)
  return {
    settings: {
      sourceControlAi: {
        ...source,
        customAgentCommand: command,
        actions: setSourceControlActionDefault(source.actions, 'dictationCleanup', {
          agentId: recipeAgent
        })
      }
    },
    voiceSettings: {
      ...getDefaultVoiceSettings(),
      aiCleanup,
      aiCleanupConsentAgent: consentAgent
    }
  }
}

describe('planVoiceCleanupAgentChange', () => {
  it('asks for Custom consent when Custom has no command yet', () => {
    for (const command of ['', '   ']) {
      const input = setup({ command, consentAgent: 'opencode', aiCleanup: true })
      expect(planVoiceCleanupAgentChange({ ...input, selection: 'custom' })).toEqual({
        kind: 'confirm',
        agentId: 'custom',
        selection: 'custom'
      })
    }
  })

  it('keeps the consent gate while an approved Custom command is still unresolved', () => {
    const input = setup({
      command: '',
      consentAgent: 'custom',
      recipeAgent: 'custom',
      aiCleanup: true
    })
    expect(planVoiceCleanupAgentChange({ ...input, selection: 'opencode' })).toEqual({
      kind: 'confirm',
      agentId: 'opencode',
      selection: 'opencode'
    })
  })

  it('saves a Custom selection without consent while cleanup is off', () => {
    const input = setup({ command: '', consentAgent: 'opencode', aiCleanup: false })
    expect(planVoiceCleanupAgentChange({ ...input, selection: 'custom' })).toEqual({
      kind: 'save',
      selection: 'custom'
    })
  })
})
