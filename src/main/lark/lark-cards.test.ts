import { describe, expect, it } from 'vitest'
import {
  LARK_CARD_MAX_BYTES,
  buildPromptCard,
  buildResolvedPromptCard,
  buildStatusCard,
  prepareAnswerDelivery,
  serializedCardByteLength
} from './lark-cards'

describe('Lark Card JSON 1.0 builder', () => {
  it('builds a Card JSON 1.0 status card with update_multi and an action-wrapped Stop button', () => {
    const card = buildStatusCard({
      statusText: 'Running tests…',
      stepLabel: 'Step 2',
      botName: 'Scout',
      canStop: true,
      stopValue: { action: 'stop', conversationId: 'cli_1:oc_1' }
    })

    expect('schema' in card).toBe(false)
    expect('body' in card).toBe(false)
    expect(card.config).toEqual({ wide_screen_mode: true, update_multi: true })
    expect(card.elements).toHaveLength(3)
    expect(card.elements[1]).toEqual({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          type: 'default',
          text: { tag: 'plain_text', content: 'Stop' },
          value: { action: 'stop', conversationId: 'cli_1:oc_1' }
        }
      ]
    })
  })

  it('builds interactive approval/question prompt cards and buttonless resolved cards', () => {
    const prompt = buildPromptCard({
      promptId: 'prompt_1',
      kind: 'approval',
      title: 'Run shell command?',
      body: '`pnpm test`',
      options: [
        { id: 'allow', label: 'Allow', style: 'primary' },
        { id: 'deny', label: 'Deny', style: 'danger' }
      ],
      footerText: 'Scout'
    })
    expect('schema' in prompt).toBe(false)
    expect(prompt.header?.template).toBe('orange')
    const action = prompt.elements.find((el) => el.tag === 'action')
    expect(action).toEqual({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          type: 'primary',
          text: { tag: 'plain_text', content: 'Allow' },
          value: { action: 'answer', promptId: 'prompt_1', optionId: 'allow' }
        },
        {
          tag: 'button',
          type: 'danger',
          text: { tag: 'plain_text', content: 'Deny' },
          value: { action: 'answer', promptId: 'prompt_1', optionId: 'deny' }
        }
      ]
    })

    const resolved = buildResolvedPromptCard({
      title: 'Run shell command?',
      resolutionText: 'Answered by Ada: Allow',
      footerText: 'Scout'
    })
    expect(
      resolved.elements.filter((el) => el.tag === 'action' || el.tag === 'button')
    ).toHaveLength(0)
    expect(resolved.header?.template).toBe('grey')
  })

  it('keeps short answers inline and switches answers >24 KB to reply.md file upload with bounded summary card', () => {
    const shortDelivery = prepareAnswerDelivery({
      markdown: 'All checks passed.',
      footerText: 'Scout · Took 4s'
    })
    expect(shortDelivery.mode).toBe('card')

    const longMarkdown = '飞书回复内容 — '.repeat(3_500)
    expect(Buffer.byteLength(longMarkdown, 'utf-8')).toBeGreaterThan(LARK_CARD_MAX_BYTES)

    const longDelivery = prepareAnswerDelivery({
      markdown: longMarkdown,
      footerText: 'Scout · Took 14s'
    })
    expect(longDelivery.mode).toBe('file_upload')
    if (longDelivery.mode === 'file_upload') {
      expect(longDelivery.fileName).toBe('reply.md')
      expect(longDelivery.fileBytes.toString('utf-8')).toBe(longMarkdown)
      expect(serializedCardByteLength(longDelivery.summaryCard)).toBeLessThanOrEqual(
        LARK_CARD_MAX_BYTES
      )
    }
  })

  it('drops an oversized footer so the summary card stays within the limit', () => {
    const delivery = prepareAnswerDelivery({
      markdown: 'ok'.repeat(20_000),
      footerText: 'x'.repeat(LARK_CARD_MAX_BYTES)
    })
    expect(delivery.mode).toBe('file_upload')
    if (delivery.mode === 'file_upload') {
      expect(serializedCardByteLength(delivery.summaryCard)).toBeLessThanOrEqual(
        LARK_CARD_MAX_BYTES
      )
    }
  })
})
