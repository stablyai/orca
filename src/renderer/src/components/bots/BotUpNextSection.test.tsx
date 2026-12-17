// @vitest-environment happy-dom

// When a started or dismissed suggestion's line goes, and what the section forgets once it has.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { glowNativeChatComposer } from '@/components/native-chat/native-chat-composer-glow'
import type * as BotHostViewsModule from '@/lib/bot-host-views'
import type { Bot } from '../../../../shared/bot-types'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { BotUpNext, Suggestion } from '../../../../shared/bots/bot-look-around'
import { botUpNextGlowScope, useBotUpNextReveal } from './bot-up-next-reveal'
import { BotUpNextSection } from './BotUpNextSection'

const actions = vi.hoisted(() => ({
  startSuggestion: vi.fn(async () => true),
  dismissSuggestion: vi.fn<(bot: Bot, id: string) => Promise<boolean>>(async () => true),
  lookNow: vi.fn(async () => true)
}))

vi.mock('./bot-up-next-actions', () => actions)
vi.mock('@/lib/bot-up-next-unseen', () => ({ markBotUpNextSeen: async () => {} }))
vi.mock('@/lib/bot-host-views', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHostViewsModule>()),
  useBotHostOffline: () => false
}))

const bot = makeTestBot({ id: 'bot-1' })

const suggestion = (id: string): Suggestion => ({
  id,
  title: `Title ${id}`,
  why: `Why ${id}`,
  ask: id,
  createdAt: 1
})

const upNext = (...ids: string[]): BotUpNext => ({
  state: { running: false, seenAt: 2 },
  items: ids.map(suggestion)
})

function Section({ list, hidden }: { list: BotUpNext; hidden?: boolean }): React.JSX.Element {
  return (
    <TooltipProvider>
      <BotUpNextSection bot={bot} upNext={list} hidden={hidden} />
      <button type="button">Outside</button>
    </TooltipProvider>
  )
}

const button = (name: string): HTMLElement => screen.getByRole('button', { name })
const section = (): HTMLElement => {
  const found = button('Suggestions').closest('section')
  if (!found) {
    throw new Error('No Suggestions section')
  }
  return found
}
const dismiss = (id: string): void => {
  act(() => button(`Dismiss: Title ${id}`).focus())
  fireEvent.click(button(`Dismiss: Title ${id}`))
}

beforeEach(() => {
  window.localStorage.clear()
  actions.dismissSuggestion.mockClear()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps the lines while the pointer or keyboard focus is anywhere in the section', () => {
  render(<Section list={upNext('a', 'b')} />)
  fireEvent.click(button('Show 1 more'))
  dismiss('a')
  expect(document.activeElement).toBe(button('Undo dismiss: Title a'))

  // The pointer goes from the rows up to the header, then keyboard focus does.
  fireEvent.pointerOut(button('Undo dismiss: Title a'), { relatedTarget: button('Suggestions') })
  act(() => button('Suggestions').focus())
  dismiss('b')

  expect(screen.getAllByText('Dismissed')).toHaveLength(2)
  expect(document.activeElement).toBe(button('Undo dismiss: Title b'))
  expect(actions.dismissSuggestion).not.toHaveBeenCalled()

  act(() => button('Outside').focus())

  expect(screen.queryByText('Dismissed')).toBeNull()
  expect(actions.dismissSuggestion.mock.calls.map(([, id]) => id)).toEqual(['a', 'b'])
})

it('sends the dismissals once the pointer leaves the section, not just its rows', () => {
  render(<Section list={upNext('a')} />)
  fireEvent.click(button('Dismiss: Title a'))
  // A pointer's click leaves no keyboard focus to hold the line.
  vi.spyOn(section(), 'matches').mockReturnValue(false)

  fireEvent.pointerOut(button('Undo dismiss: Title a'), { relatedTarget: button('Suggestions') })

  expect(actions.dismissSuggestion).not.toHaveBeenCalled()

  fireEvent.pointerOut(section(), { relatedTarget: document.body })

  expect(screen.queryByText('Dismissed')).toBeNull()
  expect(actions.dismissSuggestion).toHaveBeenCalledTimes(1)
})

it('without hover, keeps Undo past the timer while keyboard focus is in the section', () => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {}
  }))
  render(<Section list={upNext('a')} />)
  dismiss('a')

  act(() => vi.advanceTimersByTime(8_000))

  expect(document.activeElement).toBe(button('Undo dismiss: Title a'))
  expect(actions.dismissSuggestion).not.toHaveBeenCalled()

  act(() => button('Outside').focus())

  expect(actions.dismissSuggestion).toHaveBeenCalledTimes(1)
})

it('forgets a settled suggestion once the host no longer lists it', async () => {
  const view = render(<Section list={upNext('a', 'b')} />)
  dismiss('a')
  await act(async () => button('Outside').focus())
  expect(screen.queryByText('Title a')).toBeNull()

  view.rerender(<Section list={upNext('b')} />)
  view.rerender(<Section list={upNext('a', 'b')} />)

  expect(screen.getByText('Title a')).toBeTruthy()
})

it('lists a suggestion again when the host did not take its dismissal', async () => {
  actions.dismissSuggestion.mockResolvedValueOnce(false)
  render(<Section list={upNext('a')} />)
  dismiss('a')
  expect(screen.queryByText('Title a')).toBeNull()

  await act(async () => button('Outside').focus())

  expect(screen.getByText('Title a')).toBeTruthy()
})

it('shows every suggestion when the sidebar count is clicked under a filter, which the reveal clears', () => {
  function Filtered(): React.JSX.Element {
    const [filtered, setFiltered] = useState(true)
    useBotUpNextReveal(bot.id, () => setFiltered(false))
    return <Section list={upNext('a', 'b')} hidden={filtered} />
  }
  vi.useFakeTimers()
  render(<Filtered />)
  expect(screen.queryByText('Suggestions')).toBeNull()

  act(() => glowNativeChatComposer(botUpNextGlowScope(bot.id)))

  expect(screen.getByText('Title a')).toBeTruthy()
  expect(screen.getByText('Title b')).toBeTruthy()
  // The flash ends, so no later test starts in one.
  act(() => vi.advanceTimersByTime(2_000))
})
