import { describe, expect, it } from 'vitest'
import type { ConnectorEvent } from '../../shared/connectors/connector-cloud-contract'
import { answerFor } from './connector-event-wire'
import { capAnswer } from './connector-snapshot'

const NOTE = '_… cut short here. The full answer is in Orca._'

describe('capAnswer', () => {
  it('says an answer was cut, within the limit, never splitting a character', () => {
    const capped = capAnswer('é'.repeat(5_000), 1_000)
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(1_000)
    expect(capped.endsWith(`\n\n${NOTE}`)).toBe(true)
    expect(capped).not.toContain('�')
  })
})

describe('capAnswer closing an open code block', () => {
  const body = 'const a = 1\n'.repeat(200)
  it.each([
    ['~~~js', '~~~'],
    ['````md', '````'],
    // A fence of the other kind inside the block is its content, and closes nothing.
    ['```js\n~~~', '```']
  ])('closes %j with %j', (opener, closing) => {
    const capped = capAnswer(`Intro\n${opener}\n${body}`, 600)
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(600)
    expect(capped.endsWith(`const a = 1\n${closing}\n\n${NOTE}`)).toBe(true)
  })

  it('opens no block for a line of inline code that starts with backticks', () => {
    const capped = capAnswer(`\`\`\`code\`\`\` text\n${'word '.repeat(400)}`, 600)
    expect(capped.endsWith(`word\n\n${NOTE}`)).toBe(true)
  })

  it('adds no fence after a block that already closed', () => {
    const capped = capAnswer(`\`\`\`\nx\n\`\`\`\n${'word '.repeat(400)}`, 600)
    expect(capped.endsWith(`word\n\n${NOTE}`)).toBe(true)
  })
})

describe('answerFor', () => {
  const reply: ConnectorEvent = {
    kind: 'reply',
    conversation: { source: 'slack', externalId: 'T1:C1:1.0' },
    deliveryIds: ['d1'],
    answerDeliveryId: 'd1',
    outcome: 'answered',
    prose: 'a'.repeat(20_000)
  }

  it('cuts a reply’s prose to 8 KB only for a cloud that doesn’t list answers.long', () => {
    expect(answerFor(reply, new Set(['answers.long']))).toBe(reply)
    const cut = answerFor(reply, new Set())
    expect(cut).toMatchObject({ kind: 'reply', answerDeliveryId: 'd1' })
    expect(cut.kind === 'reply' && cut.prose).toBe(
      `${'a'.repeat(8_137)}\n\n_… cut short here. The full answer is in Orca._`
    )
  })
})

describe('answerFor replaying a turn end saved before it was scrubbed', () => {
  const link = "[draft](https://x.dev/(it's)/Users/ada/r.html)"
  const saved = (source: 'slack' | 'github'): ConnectorEvent => ({
    kind: 'turn-ended',
    conversation:
      source === 'slack' ? { source, externalId: 'T1:C1:1.0' } : { source, externalId: 'o/r#1' },
    paneKey: 'pane-1',
    turnId: 3,
    at: 1,
    stopReason: null,
    lastAssistantMessage: `${link} is at /Users/ada/reports/r.html`
  })

  it('shortens the Slack answer’s path and keeps its complete remote link as written', () => {
    expect(answerFor(saved('slack'), new Set(['answers.long']))).toMatchObject({
      lastAssistantMessage: `${link} is at r.html`
    })
  })

  it('sends any other source’s answer as written, as the same event', () => {
    const event = saved('github')
    expect(answerFor(event, new Set(['answers.long']))).toBe(event)
  })
})
