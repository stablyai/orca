// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotItemStatus } from '../../../../../shared/bots/bot-items'
import type { BotItemQuestion } from '../../../../../shared/bots/bot-item-question-view'
import { NativeChatBotNeedsYouCards } from './NativeChatBotNeedsYouCard'

// The item list the bot's Items tab reads: the row follows it while that read is current.
const live = vi.hoisted(() => {
  const items: { uid: string; status: BotItemStatus; question?: BotItemQuestion | null }[] = []
  const state = { items, current: true }
  return state
})

vi.mock('@/components/bots/bot-workspace', () => ({
  useBotForWorkspace: () => ({ id: 'bot-1', hostId: 'local' }),
  useBotGroupForWorkspace: () => null
}))
vi.mock('@/components/bots/items/use-bot-items', () => ({
  useBotItems: () => ({ read: { items: live.items } }),
  isBotItemsReadCurrent: () => live.current
}))

afterEach(() => {
  cleanup()
  live.items = []
  live.current = true
})

const asked = [{ uid: 'item-1', question: 'Ship it?' }]
const askedQuestion = [{ uid: 'item-1', question: 'Ship it?', questionId: 'q1' }]

it('asks while the item needs the owner', () => {
  live.items = [{ uid: 'item-1', status: 'needs_you' }]
  render(<NativeChatBotNeedsYouCards items={asked} />)
  expect(screen.getByText('Needs you')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Open' })).toBeTruthy()
})

it('follows the item once it stops needing the owner', () => {
  live.items = [{ uid: 'item-1', status: 'needs_you' }]
  const { rerender } = render(<NativeChatBotNeedsYouCards items={asked} />)
  live.items = [{ uid: 'item-1', status: 'working' }]
  rerender(<NativeChatBotNeedsYouCards items={asked} />)
  expect(screen.queryByText('Needs you')).toBeNull()
  expect(screen.getByText('In progress')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Open' }).className).toContain('text-muted-foreground')
  expect(screen.getByText('Ship it?')).toBeTruthy()
})

it('keeps asking until the item is read', () => {
  live.items = []
  render(<NativeChatBotNeedsYouCards items={asked} />)
  expect(screen.getByText('Needs you')).toBeTruthy()
})

it('keeps asking from a list read that is behind', () => {
  live.items = [{ uid: 'item-1', status: 'working' }]
  live.current = false
  render(<NativeChatBotNeedsYouCards items={asked} />)
  expect(screen.getByText('Needs you')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Open' })).toBeTruthy()
})

it('does not re-ask an earlier question when the item asks again', () => {
  live.items = [
    { uid: 'item-1', status: 'needs_you', question: { eventId: 'q2', text: 'Pick a colour?' } }
  ]
  const { container } = render(<NativeChatBotNeedsYouCards items={askedQuestion} />)
  expect(container.querySelector('[data-bot-needs-you]')).toBeNull()
  expect(screen.getByRole('button', { name: 'Open' }).className).toContain('text-muted-foreground')
  expect(screen.getByText('Ship it?')).toBeTruthy()
})

it('asks for the item question the note names', () => {
  live.items = [
    { uid: 'item-1', status: 'needs_you', question: { eventId: 'q1', text: 'Ship it?' } }
  ]
  render(<NativeChatBotNeedsYouCards items={askedQuestion} />)
  expect(screen.getByRole('button', { name: 'Open' })).toBeTruthy()
})
