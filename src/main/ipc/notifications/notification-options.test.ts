import { describe, expect, it } from 'vitest'
import { mobilePushAlertContent } from '../../../shared/notifications/mobile-push-alert'
import { buildNotificationOptions } from './notification-options'

const done = (extra: Partial<Parameters<typeof buildNotificationOptions>[0]>) =>
  buildNotificationOptions({
    source: 'agent-task-complete',
    agentType: 'claude',
    agentState: 'done',
    ...extra
  })

describe('buildNotificationOptions', () => {
  it('strips Markdown from assistant replies before the 180-character truncation for desktop and phone push', () => {
    const longUrl = `https://example.com/${'segment/'.repeat(30)}report`
    const result = done({
      agentLastAssistantMessage: `## Summary\n- **Next:** review [the report](${longUrl}) and check \`foo_bar_baz\``
    })
    expect(result.body).toBe('Summary Next: review the report and check foo_bar_baz')

    expect(
      mobilePushAlertContent({
        type: 'notification',
        source: 'agent-task-complete',
        agentState: 'done',
        notificationSeq: 1,
        notificationEpoch: 'epoch-1',
        ...result
      })?.body
    ).toBe('Summary Next: review the report and check foo_bar_baz')

    const longPlain = done({ agentLastAssistantMessage: `**Done:** ${'word '.repeat(50)}` })
    expect(longPlain.body.length).toBe(180)
    expect(longPlain.body.startsWith('Done: word ') && longPlain.body.endsWith('…')).toBe(true)
  })

  it('resolves Slack mentions and labeled links before stripping Markdown', () => {
    const result = done({
      agentRepliesInSlack: true,
      agentLastAssistantMessage:
        '<@U12345|alice_smith> <#C12345|eng> **Ready:** see <https://x.com|the report> for `deploy_v2`'
    })
    expect(result.body).toBe('@alice_smith #eng Ready: see the report for deploy_v2')
  })

  it('strips Markdown from pending blocking questions', () => {
    const result = done({
      agentState: 'blocked',
      agentPendingPrompt: { question: 'Should I update **config.ts** or keep `legacy_mode`?' }
    })
    expect(result.body).toBe('Should I update config.ts or keep legacy_mode?')
  })

  it('falls back to status copy on markup-only replies and leaves tool lines and failure copy untouched', () => {
    expect(
      done({ agentLastAssistantMessage: '---', agentToolName: 'Bash', agentToolInput: 'ls *.ts' })
        .body
    ).toBe('Claude finished.')

    expect(
      done({
        agentState: 'blocked',
        agentToolName: 'Bash',
        agentToolInput: 'ls *.ts && cat __init__.py'
      }).body
    ).toBe('Using Bash: ls *.ts && cat __init__.py')

    expect(
      done({
        agentType: 'codex',
        agentTurnOutcome: 'failure',
        agentFailure: { kind: 'contextFull' },
        agentLastAssistantMessage: '**ignored**'
      }).body
    ).not.toContain('ignored')
  })
})
