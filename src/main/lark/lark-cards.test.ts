import { describe, expect, it } from 'vitest'
import {
  LARK_CARD_MAX_BYTES,
  buildNoteCard,
  buildPromptCard,
  buildResolvedPromptCard,
  buildStatusCard,
  prepareAnswerDelivery,
  serializedCardByteLength
} from './lark-cards'

describe('Lark Card JSON 2.0 builder', () => {
  it('builds a schema 2.0 status card with update_multi and a Stop callback button', () => {
    const card = buildStatusCard({
      statusText: 'Running tests…',
      stepLabel: 'Step 2',
      botName: 'Scout',
      canStop: true,
      stopValue: { action: 'stop', conversationId: 'cli_1:oc_1' }
    })

    expect(card.schema).toBe('2.0')
    expect(card.config).toEqual({ wide_screen_mode: true, update_multi: true })
    expect(card.body.elements).toHaveLength(3)
    expect(card.body.elements[1]).toEqual({
      tag: 'button',
      type: 'default',
      text: { tag: 'plain_text', content: 'Stop' },
      behaviors: [
        {
          type: 'callback',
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
    expect(prompt.schema).toBe('2.0')
    expect(prompt.header?.template).toBe('orange')
    const buttons = prompt.body.elements.filter((el) => el.tag === 'button')
    expect(buttons).toHaveLength(2)

    const resolved = buildResolvedPromptCard({
      title: 'Run shell command?',
      resolutionText: 'Answered by Ada: Allow',
      footerText: 'Scout'
    })
    expect(resolved.body.elements.filter((el) => el.tag === 'button')).toHaveLength(0)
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

  it('clips oversized prompt card bodies and titles so approval cards stay within the 24 KB safety cap', () => {
    const oversizedCommand = `python3 -c "${'echo hi; '.repeat(5_000)}"`
    expect(Buffer.byteLength(oversizedCommand, 'utf-8')).toBeGreaterThan(LARK_CARD_MAX_BYTES)
    const card = buildPromptCard({
      promptId: 'prompt_big',
      kind: 'approval',
      title: `Approve ${'X'.repeat(30_000)}`,
      body: oversizedCommand,
      options: [
        { id: 'allow', label: 'Allow', style: 'primary' },
        { id: 'deny', label: 'Deny', style: 'default' }
      ],
      footerText: 'Scout'
    })
    expect(serializedCardByteLength(card)).toBeLessThanOrEqual(LARK_CARD_MAX_BYTES)
    const bodyEl = card.body.elements[0]
    expect(bodyEl?.tag).toBe('markdown')
    expect(String(bodyEl?.content)).toMatch(/…$/)
  })

  it('numbers clipped options with a legend when truncation creates identical button labels', () => {
    const sharedPrefix = 'Deploy release bundle to environment '.repeat(4)
    const card = buildPromptCard({
      promptId: 'prompt_collide',
      kind: 'question',
      title: 'Pick target',
      body: 'Choose deployment target:',
      options: [
        { id: '1', label: `${sharedPrefix}staging-us-west` },
        { id: '2', label: `${sharedPrefix}prod-eu-central` }
      ]
    })
    expect(serializedCardByteLength(card)).toBeLessThanOrEqual(LARK_CARD_MAX_BYTES)
    const buttons = card.body.elements.filter((el) => el.tag === 'button')
    const buttonTexts = buttons.map((btn) =>
      typeof btn.text === 'object' &&
      btn.text !== null &&
      'content' in btn.text &&
      typeof btn.text.content === 'string'
        ? btn.text.content
        : ''
    )
    expect(buttonTexts).toHaveLength(2)
    expect(buttonTexts[0]).toMatch(/^1\. /)
    expect(buttonTexts[1]).toMatch(/^2\. /)
    expect(buttonTexts[0]).not.toBe(buttonTexts[1])
    const bodyEl = card.body.elements[0]
    expect(String(bodyEl?.content)).toContain('staging-us-west')
    expect(String(bodyEl?.content)).toContain('prod-eu-central')
  })

  it('bounds oversized resolved prompt card titles and quote-heavy actor names within LARK_CARD_MAX_BYTES', () => {
    const resolved = buildResolvedPromptCard({
      title: `Question ${'H'.repeat(40_000)}`,
      resolutionText: `Answered by ${'"'.repeat(20_000)}: **Yes**`,
      footerText: 'F'.repeat(1_000)
    })
    expect(serializedCardByteLength(resolved)).toBeLessThanOrEqual(LARK_CARD_MAX_BYTES)
    expect(resolved.header?.title.content).toMatch(/…$/)
    expect(String(resolved.body.elements[0]?.content)).toMatch(/…$/)
  })

  it('builds a grey note card with config.summary matching the note text for push previews', () => {
    const text = 'No reply was written. Ask again if you still need one.'
    const card = buildNoteCard(text)

    expect(card).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        summary: { content: text }
      },
      body: {
        elements: [{ tag: 'markdown', content: `<font color="grey">${text}</font>` }]
      }
    })
  })
})
