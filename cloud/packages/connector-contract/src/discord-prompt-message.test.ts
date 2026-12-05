import { describe, expect, it } from 'vitest'
import {
  DISCORD_PROMPT_LIMITS,
  discordPromptAnswer,
  discordPromptMessage,
  discordPromptRefusal,
  discordPromptSettled,
  readDiscordPromptCustomId,
  type DiscordPromptButton
} from './discord-prompt-message.js'
import type { ConnectorPendingPrompt } from './event-messages.js'

const CARD = { binding: 'b'.repeat(64), orcaUrl: 'https://orca.example/open/chat-1' }

const approval = (labels: string[]): ConnectorPendingPrompt => ({
  kind: 'approval',
  promptId: 'p'.repeat(128),
  tool: 'Bash',
  summary: 'rm -rf build',
  options: labels.map((label, index) => ({ id: `o${index}`, label }))
})

const question = (
  options: { label: string; description?: string }[],
  extra: Partial<Extract<ConnectorPendingPrompt, { kind: 'question' }>> = {}
): ConnectorPendingPrompt => ({
  kind: 'question',
  promptId: 'q1',
  question: 'Which branch?',
  options: options.map((option, index) => ({ id: `o${index}`, ...option })),
  ...extra
})

const buttons = (prompt: ConnectorPendingPrompt, card = CARD): DiscordPromptButton[] =>
  discordPromptMessage(prompt, card).components.flatMap((row) => row.components)

describe('discordPromptMessage', () => {
  it('shows an approval’s options as buttons bound to the card, deny in red', () => {
    const message = discordPromptMessage(approval(['Allow once', 'Allow always', 'Deny']), CARD)
    expect(message.shows).toBe('buttons')
    expect(message.content).toBe('**Approval needed: Bash**\nrm -rf build')
    expect(message.allowed_mentions).toEqual({ parse: [] })
    expect(message.components).toEqual([
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: 'Allow once', custom_id: `orca-prompt:${CARD.binding}:0` },
          { type: 2, style: 2, label: 'Allow always', custom_id: `orca-prompt:${CARD.binding}:1` },
          { type: 2, style: 4, label: 'Deny', custom_id: `orca-prompt:${CARD.binding}:2` }
        ]
      }
    ])
  })

  it('keeps every custom_id within 100 characters, whatever the promptId', () => {
    for (const button of buttons(approval(['Allow', 'Deny']))) {
      expect('custom_id' in button && button.custom_id.length).toBeLessThanOrEqual(
        DISCORD_PROMPT_LIMITS.maxCustomIdChars
      )
    }
  })

  it('puts at most 5 buttons in a row and 5 rows in a message', () => {
    const labels = Array.from({ length: 25 }, (_, index) => `Branch ${index}`)
    const message = discordPromptMessage(question(labels.map((label) => ({ label }))), CARD)
    expect(message.components).toHaveLength(5)
    expect(message.components.every((row) => row.components.length === 5)).toBe(true)
  })

  it('links to Orca when the options don’t fit in 25 buttons', () => {
    const labels = Array.from({ length: 26 }, (_, index) => ({ label: `Branch ${index}` }))
    const message = discordPromptMessage(question(labels), CARD)
    expect(message.shows).toBe('link')
    expect(buttons(question(labels))).toEqual([
      { type: 2, style: 5, label: 'Answer in Orca', url: CARD.orcaUrl }
    ])
  })

  it('cuts a label to 80 characters and names a blank one', () => {
    const [long, blank] = buttons(question([{ label: 'x'.repeat(200) }, { label: '  ' }]))
    expect(long?.label).toHaveLength(DISCORD_PROMPT_LIMITS.maxButtonLabelChars)
    expect(long?.label.endsWith('…')).toBe(true)
    expect(blank?.label).toBe('Option 2')
  })

  it('never cuts an emoji in half', () => {
    const [button] = buttons(question([{ label: `${'x'.repeat(78)}😀😀` }]))
    expect(button?.label).toBe(`${'x'.repeat(78)}…`)
  })

  it('links to Orca when two labels read the same once cut', () => {
    const same = 'y'.repeat(100)
    expect(discordPromptMessage(question([{ label: same }, { label: `${same}!` }]), CARD).shows).toBe(
      'link'
    )
  })

  it('keeps the text within 2,000 characters', () => {
    const prompt = question([{ label: 'Yes' }], { question: 'z'.repeat(5000) })
    expect(discordPromptMessage(prompt, CARD).content).toHaveLength(
      DISCORD_PROMPT_LIMITS.maxContentChars
    )
  })

  it('lists options’ descriptions under the question', () => {
    const message = discordPromptMessage(
      question([{ label: 'main', description: 'The default branch' }], { header: 'Branch' }),
      CARD
    )
    expect(message.content).toBe('**Branch**\nWhich branch?\n- **main**: The default branch')
  })

  it.each([
    ['an unsupported prompt', { kind: 'unsupported', promptId: 'u1', text: 'Pick files' }],
    ['an approval with no options', approval([])],
    ['a question with no options', question([])],
    ['a prompt raised outside the conversation', { ...approval(['Allow']), raisedBy: 'orca' }]
  ] as [string, ConnectorPendingPrompt][])('shows %s only as a link to Orca', (_case, prompt) => {
    const message = discordPromptMessage(prompt, CARD)
    expect(message.shows).toBe('link')
    expect(buttons(prompt).every((button) => button.style === 5)).toBe(true)
  })

  it('never shows an outside prompt’s details', () => {
    const message = discordPromptMessage({ ...approval(['Allow']), raisedBy: 'orca' }, CARD)
    expect(message.content).not.toContain('rm -rf')
  })

  it('says to open Orca when there is no https link to give', () => {
    const prompt: ConnectorPendingPrompt = { kind: 'unsupported', promptId: 'u1' }
    for (const orcaUrl of [null, 'orca://chat/1', `https://x.example/${'a'.repeat(600)}`]) {
      const message = discordPromptMessage(prompt, { ...CARD, orcaUrl })
      expect(message.components).toEqual([])
      expect(message.content).toContain('Open Orca to answer this.')
    }
  })

  it('asks for a reply to a free-text question shown by reply', () => {
    const message = discordPromptMessage(question([], { byReply: true }), CARD)
    expect(message.shows).toBe('reply')
    expect(message.components).toEqual([])
  })

  it('refuses a binding that wouldn’t fit a custom_id', () => {
    expect(() => discordPromptMessage(question([{ label: 'a' }]), { ...CARD, binding: 'short' })).toThrow()
    expect(() =>
      discordPromptMessage(question([{ label: 'a' }]), { ...CARD, binding: 'b'.repeat(65) })
    ).toThrow()
  })
})

describe('a press', () => {
  const prompt = approval(['Allow', 'Deny'])

  it('answers only an option of the prompt its binding names', () => {
    const [allow] = buttons(prompt)
    const press = readDiscordPromptCustomId(allow && 'custom_id' in allow ? allow.custom_id : '')
    expect(press).toEqual({ binding: CARD.binding, optionIndex: 0 })
    expect(press && discordPromptAnswer(prompt, press, CARD.binding)).toEqual({
      promptId: prompt.promptId,
      optionId: 'o0'
    })
  })

  it('answers nothing for another card, a missing option or a link-only prompt', () => {
    const press = { binding: CARD.binding, optionIndex: 0 }
    expect(discordPromptAnswer(prompt, press, 'c'.repeat(64))).toBeNull()
    expect(discordPromptAnswer(prompt, { ...press, optionIndex: 7 }, CARD.binding)).toBeNull()
    expect(
      discordPromptAnswer({ kind: 'unsupported', promptId: 'u1' }, press, CARD.binding)
    ).toBeNull()
    expect(discordPromptAnswer({ ...prompt, raisedBy: 'orca' }, press, CARD.binding)).toBeNull()
  })

  it('reads no other custom_id', () => {
    for (const customId of ['orca-prompt:short:0', `orca-prompt:${CARD.binding}:x`, 'other:1']) {
      expect(readDiscordPromptCustomId(customId)).toBeNull()
    }
  })

  it('is refused with an ephemeral reply that answers nothing', () => {
    expect(discordPromptRefusal('answered')).toEqual({
      type: 4,
      data: { content: 'This was already answered.', flags: 64, allowed_mentions: { parse: [] } }
    })
  })

  it('leaves a settled card without buttons, within 2,000 characters', () => {
    const settled = discordPromptSettled({ content: 'q'.repeat(2000) }, 'Answered in Orca: Allow')
    expect(settled.components).toEqual([])
    expect(settled.content.length).toBeLessThanOrEqual(DISCORD_PROMPT_LIMITS.maxContentChars)
    expect(settled.content.endsWith('_Answered in Orca: Allow_')).toBe(true)
  })
})
