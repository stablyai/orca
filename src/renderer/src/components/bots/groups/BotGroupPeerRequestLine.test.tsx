// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string, vars?: Record<string, string>) =>
    Object.entries(vars ?? {}).reduce(
      (text, [name, value]) => text.replace(`{{${name}}}`, String(value)),
      fallback
    )
}))
vi.mock('@/i18n/use-ui-language-revision', () => ({ useUiLanguageRevision: () => 0 }))

afterEach(cleanup)

const message = (requester?: BotGroupMessage['requester']): BotGroupMessage => ({
  id: 'mail:writer:1',
  groupId: 'room',
  sequence: 2,
  author: { kind: 'bot', id: 'writer', name: 'Writer' },
  text: 'Scout asked Writer',
  createdAt: 1,
  ...(requester ? { requester } : {}),
  turns: [
    {
      operationId: 'writer-turn',
      botId: 'writer',
      botName: 'Writer',
      avatar: null,
      agent: 'claude',
      sessionId: 'bot-group-member-writer'
    }
  ]
})

const question = (): Element | null => document.querySelector('[data-group-peer-question]')

it('shows the ask text under who asked whom', () => {
  const { container } = render(
    <BotGroupPeerRequestLine
      message={message({ id: 'scout', name: 'Scout', question: 'What did the notes say?' })}
    />
  )
  expect(container.querySelector('[data-group-peer-request]')?.textContent).toBe(
    'Scout asked Writer'
  )
  expect(question()?.textContent).toBe('What did the notes say?')
})

it('keeps older lines without ask text unchanged', () => {
  render(<BotGroupPeerRequestLine message={message({ id: 'scout', name: 'Scout' })} />)
  expect(question()).toBeNull()
})

it('cuts a long question to two lines until clicked open', () => {
  const long =
    'Compare the release notes with the incident timeline and list every discrepancy. '.repeat(3)
  render(
    <BotGroupPeerRequestLine message={message({ id: 'scout', name: 'Scout', question: long })} />
  )
  const button = question()
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error('Expected an expandable question button')
  }
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(button.querySelector('span')?.className).toContain('line-clamp-2')
  fireEvent.click(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(button.querySelector('span')?.className).toBe('block')
})
