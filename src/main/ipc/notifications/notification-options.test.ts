import { describe, expect, it } from 'vitest'
import { buildNotificationOptions } from './notification-options'

describe('buildNotificationOptions', () => {
  it('sends a bot reply as plain words, without Markdown marks or table rows', () => {
    const options = buildNotificationOptions({
      source: 'agent-task-complete',
      agentLastAssistantMessage: '**Next:** do X\n| col | val |\n- item'
    })

    expect(options.body).toBe('Next: do X item')
  })

  it('plain-texts a Slack reply after the mention label is substituted', () => {
    const options = buildNotificationOptions({
      source: 'agent-task-complete',
      agentRepliesInSlack: true,
      agentLastAssistantMessage: '**Next:** ping <@U123|Ada>'
    })

    expect(options.body).toBe('Next: ping @Ada')
  })

  it('keeps a tool line when the reply is absent', () => {
    const options = buildNotificationOptions({
      source: 'agent-task-complete',
      agentToolName: 'bash',
      agentToolInput: 'df -h'
    })

    expect(options.body).toBe('Using bash: df -h')
  })
})
