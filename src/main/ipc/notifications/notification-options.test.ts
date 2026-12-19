import { describe, expect, it } from 'vitest'
import { mobilePushAlertContent } from '../../../shared/notifications/mobile-push-alert'
import { buildNotificationOptions } from './notification-options'

const build = (extra: Partial<Parameters<typeof buildNotificationOptions>[0]>) =>
  buildNotificationOptions({
    source: 'agent-task-complete',
    agentType: 'claude',
    agentState: 'done',
    ...extra
  })

describe('buildNotificationOptions', () => {
  it('strips Markdown from assistant replies before 180-char truncation for desktop and phone push', () => {
    const longUrl = `https://example.com/${'segment/'.repeat(30)}report`
    const result = build({
      agentLastAssistantMessage: `## Summary\n- **Next:** review [the report](${longUrl}) and check \`foo_bar_baz\``
    })
    const expected = 'Summary Next: review the report and check foo_bar_baz'
    expect(result.body).toBe(expected)
    const alert = mobilePushAlertContent({
      type: 'notification',
      source: 'agent-task-complete',
      agentState: 'done',
      notificationSeq: 1,
      notificationEpoch: 'e1',
      ...result
    })
    expect(alert?.body).toBe(expected)
    const longPlain = build({ agentLastAssistantMessage: `**Done:** ${'word '.repeat(50)}` }).body
    expect(longPlain.length).toBe(180)
    expect(longPlain.startsWith('Done: word ') && longPlain.endsWith('…')).toBe(true)
  })

  it('reserves the localized verdict for a named desktop tab without adding its name to phone text', () => {
    const request = {
      source: 'agent-task-complete',
      agentState: 'blocked',
      worktreeLabel: 'long workspace '.repeat(8),
      desktopTabLabel: 'Release notes'
    } as const
    const desktop = buildNotificationOptions(
      request,
      (key, fallback) => (key.endsWith('.needsInput') ? 'awaiting review' : fallback),
      'desktop'
    )
    expect(desktop.title).toContain(request.desktopTabLabel)
    expect(desktop.title).toMatch(/awaiting review$/)
    expect(desktop.title.length).toBeLessThanOrEqual(44)
    expect(buildNotificationOptions(request).title).not.toContain(request.desktopTabLabel)
  })

  it('drops the dangling link when a host has clipped a Markdown reply inside its destination', () => {
    const result = buildNotificationOptions(
      {
        source: 'agent-task-complete',
        agentLastAssistantMessage: '**Build passed.** [Details](https://example.com/rep…'
      },
      undefined,
      'desktop'
    )
    expect(result.body).toBe('Build passed.')
  })

  it('keeps the complete decision when clipping would drop the question after a long preamble', () => {
    const question = `${'The report is ready. '.repeat(12)}Should I [publish](https://example.com) it?`
    const result = buildNotificationOptions(
      { source: 'agent-task-complete', agentState: 'blocked', agentPendingPrompt: { question } },
      undefined,
      'desktop'
    )
    expect(result.body).toBe('Should I publish it?')
  })

  it('resolves Slack mentions safely and strips Markdown on replies and pending prompts', () => {
    const slack = build({
      agentRepliesInSlack: true,
      agentLastAssistantMessage:
        '<@U12345|_ops_> `<#C12345|eng>` <@U12345|C:\\a_b> <@U12345|ops!>[doc](https://x.com) **Ready:** <https://x.com|report>'
    })
    expect(slack.body).toBe('@_ops_ #eng @C:\\a_b @ops!doc Ready: report')
    const prompt = { question: 'Should I update **config.ts** or keep `legacy_mode`?' }
    expect(build({ agentState: 'blocked', agentPendingPrompt: prompt }).body).toBe(
      'Should I update config.ts or keep legacy_mode?'
    )
  })

  it('falls back on markup-only replies/questions and leaves tool lines and failures untouched', () => {
    const tool = { agentToolName: 'Bash', agentToolInput: 'ls *.ts && cat __init__.py' }
    expect(build({ ...tool, agentLastAssistantMessage: '---' }).body).toBe('Claude finished.')
    const blocked = { agentState: 'blocked' as const }
    expect(
      build({
        ...blocked,
        agentPendingPrompt: { question: '---' },
        agentLastAssistantMessage: 'Build ok.'
      }).body
    ).toBe('Claude needs input.')
    expect(build({ ...tool, ...blocked }).body).toBe('Using Bash: ls *.ts && cat __init__.py')
    const fail = {
      agentType: 'codex' as const,
      agentTurnOutcome: 'failure' as const,
      agentFailure: { kind: 'contextFull' as const },
      agentLastAssistantMessage: '**ignored**'
    }
    expect(build(fail).body).not.toContain('ignored')
  })

  it('drops bot quiet markers only on bot replies and preserves non-bot replies', () => {
    expect(build({ agentBotSession: true, agentLastAssistantMessage: 'NO_REPLY' }).body).toBe(
      'Claude finished.'
    )
    expect(build({ agentBotSession: true, agentLastAssistantMessage: '**NO_REPLY**' }).body).toBe(
      'Claude finished.'
    )
    expect(
      build({ agentBotSession: true, agentLastAssistantMessage: 'Checked logs.\n\nNO_REPLY' }).body
    ).toBe('Checked logs.')
    expect(build({ agentLastAssistantMessage: 'Set the flag. `NO_REPLY`' }).body).toBe(
      'Set the flag. NO_REPLY'
    )
  })

  it('translates unknown agent fallback label and fallback body when a translator is supplied', () => {
    const zhHant: Record<string, string> = {
      'notifications.agentFallback': '代理程式',
      'notifications.agentStatus.finished': '已完成',
      'notifications.agentTaskComplete.fallbackBody': '{{agentLabel}} {{statusText}}。',
      'notifications.workspaceFallback': '工作區'
    }
    const result = buildNotificationOptions(
      { source: 'agent-task-complete', agentType: 'unknown', agentState: 'done' },
      (key, fallback) => zhHant[key] ?? fallback
    )
    expect(result).toEqual({
      title: '工作區 - 代理程式 已完成',
      body: '代理程式 已完成。'
    })
  })
})
