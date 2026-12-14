import { describe, expect, it } from 'vitest'
import {
  commandText,
  decodeDingTalkMessage,
  dingtalkConversationExternalId,
  normalizeForCard,
  parseDingTalkConversationExternalId,
  parseDingTalkPairingCommand,
  splitDingTalkMarkdown
} from './dingtalk-message-text'
import { isDingTalkWebhookUrl } from './dingtalk-rest-client'

describe('DingTalk message text', () => {
  it('detects @mentions of the robot and strips only its own mention', () => {
    const decoded = decodeDingTalkMessage(
      'dingclient0001',
      JSON.stringify({
        msgId: 'm1',
        conversationId: 'cidGroup',
        conversationType: '2',
        senderStaffId: 's1',
        senderNick: 'Maya',
        chatbotUserId: '$:bot',
        atUsers: [{ dingtalkId: '$:bot' }, { dingtalkId: '$:dan', staffId: 's2' }],
        msgtype: 'text',
        text: { content: '@Scout ask @Dan about @Scout logs ' }
      }),
      'Scout'
    )
    expect(decoded).toMatchObject({ conversationType: 'group', mentionedBot: true })
    expect(decoded?.text).toBe('ask @Dan about logs')
  })

  it('strips the leading robot mention when its name is unknown, and before punctuation when known', () => {
    const decode = (content: string, robotName?: string) =>
      decodeDingTalkMessage(
        'dingclient0001',
        JSON.stringify({
          msgId: 'm2',
          conversationId: 'cidGroup',
          conversationType: '2',
          senderStaffId: 's1',
          isInAtList: true,
          msgtype: 'text',
          text: { content }
        }),
        robotName
      )?.text
    expect(decode('@机器人\u2005stop')).toBe('stop')
    expect(decode('@Scout, check logs', 'Scout')).toBe(', check logs')
    expect(commandText('@Scout @Dan 1 ABC123')).toBe('1 ABC123')
  })

  it('round-trips external ids whose tail contains colons', () => {
    for (const target of [
      { clientId: 'dingA', kind: 'dm' as const, staffId: 'manager:42' },
      { clientId: 'dingA', kind: 'group' as const, openConversationId: 'cid+a/b:c==' }
    ]) {
      expect(parseDingTalkConversationExternalId(dingtalkConversationExternalId(target))).toEqual(
        target
      )
    }
    expect(parseDingTalkConversationExternalId('lark:x:dm:y')).toBeNull()
  })

  it('accepts only the pairing command shapes, after width and format folding', () => {
    expect(parseDingTalkPairingCommand('pair 123456')).toBe('123456')
    expect(parseDingTalkPairingCommand('/bind​ １２３４５６')).toBe('123456')
    expect(parseDingTalkPairingCommand('please pair 123456')).toBeUndefined()
    expect(parseDingTalkPairingCommand('123456')).toBeUndefined()
  })

  it('normalizes card Markdown without touching code blocks', () => {
    const out = normalizeForCard('line one\nline two\n```\na\nb\n```\nintro\n| a | b |\n|---|---|')
    expect(out).toBe('line one<br>line two\n```\na\nb\n```\nintro\n\n| a | b |\n|---|---|')
  })

  it('splits long Markdown under the limit and keeps every code block fenced', () => {
    const body = [
      '# Title',
      '```ts',
      ...Array.from({ length: 300 }, (_, i) => `const v${i} = ${i}`),
      '```',
      'x'.repeat(5000)
    ].join('\n')
    const chunks = splitDingTalkMarkdown(body, 1000)
    expect(chunks.length).toBeGreaterThan(5)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(1000)
      expect((chunk.match(/^```/gm) ?? []).length % 2).toBe(0)
    }
    expect(chunks.join('\n').replace(/\n```\n```ts/g, '')).toContain('const v299 = 299')
  })

  it('sends the access token only to DingTalk https hosts', () => {
    expect(isDingTalkWebhookUrl('https://oapi.dingtalk.com/robot/sendBySession?session=x')).toBe(
      true
    )
    expect(isDingTalkWebhookUrl('http://oapi.dingtalk.com/robot')).toBe(false)
    expect(isDingTalkWebhookUrl('https://dingtalk.com.evil.example/robot')).toBe(false)
    expect(isDingTalkWebhookUrl('https://evil.example/?u=https://oapi.dingtalk.com')).toBe(false)
  })
})
