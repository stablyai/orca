import { describe, expect, it } from 'vitest'
import { buildNotificationOptions } from './notification-options'

describe('buildNotificationOptions', () => {
  it('sends a bot reply as plain words, without Markdown marks or table rows', () => {
    const options = buildNotificationOptions({
      source: 'agent-task-complete',
      agentLastAssistantMessage: '**Next:** do X\n| col | val |\n- item'
    })

    expect(options.body).toBe('Next: do X col val item')
  })

  it('plain-texts a Slack reply after the mention label is substituted', () => {
    const options = buildNotificationOptions({
      source: 'agent-task-complete',
      agentRepliesInSlack: true,
      agentLastAssistantMessage: '**Next:** ping <@U123|Ada>'
    })

    expect(options.body).toBe('Next: ping @Ada')
  })

  it('keeps command globs and the words in a table that is the whole reply', () => {
    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: 'Run ls *.ts *.tsx',
        agentToolName: 'bash',
        agentToolInput: 'df -h'
      }).body
    ).toBe('Run ls *.ts *.tsx')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: '| API | Down |',
        agentToolName: 'bash',
        agentToolInput: 'df -h'
      }).body
    ).toBe('API Down')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: 'Use __init__.py and run ls src/**/*.ts'
      }).body
    ).toBe('Use __init__.py and run ls src/**/*.ts')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: '| State |\n| --- |\n| **Down** |'
      }).body
    ).toBe('State Down')
  })

  it('keeps emphasis marks that are part of a Slack mention label', () => {
    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentRepliesInSlack: true,
        agentLastAssistantMessage: 'Ping <@U123|*Ada*>'
      }).body
    ).toBe('Ping @*Ada*')
  })

  it('does not replace a horizontal rule with the tool line', () => {
    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentType: 'codex',
        agentState: 'done',
        agentTurnOutcome: 'success',
        agentLastAssistantMessage: '***',
        agentToolName: 'bash',
        agentToolInput: 'df -h'
      }).body
    ).toBe('Codex finished.')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentType: 'codex',
        agentState: 'done',
        agentTurnOutcome: 'success',
        agentLastAssistantMessage: '- - -',
        agentToolName: 'bash',
        agentToolInput: 'df -h'
      }).body
    ).toBe('Codex finished.')
  })

  it('plain-texts a table without outer pipes and keeps separate globs', () => {
    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: 'State | Value\n--- | ---\nAPI | Down'
      }).body
    ).toBe('State Value API Down')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: 'Use src/**/*.ts and lib/**/*.js'
      }).body
    ).toBe('Use src/**/*.ts and lib/**/*.js')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: '**Next:** see src/**/*.ts and lib/**/*.js'
      }).body
    ).toBe('Next: see src/**/*.ts and lib/**/*.js')
  })

  it('keeps an escaped pipe, a dash cell, and a bold absolute path', () => {
    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: '| Pattern |\n| --- |\n| a\\|b |'
      }).body
    ).toBe('Pattern a|b')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: '| Item | Value |\n| --- | --- |\n| widget | - |'
      }).body
    ).toBe('Item Value widget -')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: 'Updated **/tmp/config.json**'
      }).body
    ).toBe('Updated /tmp/config.json')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: 'Use src/**/file.ts and lib/**/file.js'
      }).body
    ).toBe('Use src/**/file.ts and lib/**/file.js')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: 'State | Value\n- | -\nAPI | Down'
      }).body
    ).toBe('State Value API Down')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: '**Run *.ts**'
      }).body
    ).toBe('Run *.ts')

    expect(
      buildNotificationOptions({
        source: 'agent-task-complete',
        agentLastAssistantMessage: 'Use **.ts *.tsx **.js'
      }).body
    ).toBe('Use **.ts *.tsx **.js')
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
