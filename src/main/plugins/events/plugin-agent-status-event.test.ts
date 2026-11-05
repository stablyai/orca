import { describe, expect, it } from 'vitest'
import { agentStatusChangedPayloadSchema } from '../../../shared/plugins/events/plugin-events'
import { projectPluginAgentStatusChangedPayload } from './plugin-agent-status-event'

describe('projectPluginAgentStatusChangedPayload', () => {
  it('projects `prompt: question` for a needs-you row holding an AskUserQuestion, and never its text', () => {
    const question = JSON.stringify({
      questions: [
        {
          question: 'Which database should the migration target?',
          header: 'Database',
          multiSelect: false,
          options: [{ label: 'Postgres' }, { label: 'SQLite' }]
        }
      ]
    })
    const projected = projectPluginAgentStatusChangedPayload(
      {
        worktreeId: 'wt-1',
        paneKey: 'tab-1:leaf-1',
        connectionId: null,
        receivedAt: 1_700_000_000_000,
        payload: {
          state: 'waiting',
          prompt: 'ship it',
          agentType: 'claude',
          toolName: 'AskUserQuestion',
          interactivePrompt: question
        }
      },
      null
    )
    expect(projected).toMatchObject({
      workspaceId: 'wt-1',
      paneKey: 'tab-1:leaf-1',
      state: 'waiting',
      prompt: 'question',
      receivedAt: 1_700_000_000_000
    })
    expect(agentStatusChangedPayloadSchema.parse(projected)).toEqual(projected)
    expect(JSON.stringify(projected)).not.toContain('migration')
    expect(JSON.stringify(projected)).not.toContain('Postgres')
  })
})
