// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  glowNativeChatComposer,
  NATIVE_CHAT_COMPOSER_GLOW_MS
} from '@/components/native-chat/native-chat-composer-glow'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import {
  suggestionSource,
  type BotUpNext,
  type Suggestion
} from '../../../../shared/bots/bot-look-around'
import { BotUpNextSection } from './BotUpNextSection'
import { botUpNextGlowScope } from './bot-up-next-reveal'

const bot = makeTestBot()
const link = 'https://github.com/stablyai/orca/pull/1'
const suggestion: Suggestion = {
  id: 's1',
  title: 'Review PR 1',
  why: 'It is waiting.',
  ask: 'Review PR 1',
  link,
  source: suggestionSource(link),
  createdAt: 1
}
const state = { running: false, lastLookedAt: 1, seenAt: 10 }
const empty: BotUpNext = { state, items: [] }
const loaded: BotUpNext = { state, items: [suggestion] }

const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  // Ends this test's glow so the next one starts a fresh flash.
  vi.runAllTimers()
  scrollIntoView.mockClear()
  vi.useRealTimers()
})

function renderSection(upNext: BotUpNext): (next: BotUpNext) => void {
  const { rerender } = render(<BotUpNextSection bot={bot} upNext={upNext} />, {
    wrapper: TooltipProvider
  })
  return (next) => rerender(<BotUpNextSection bot={bot} upNext={next} />)
}

it('scrolls to suggestions that arrive after the sidebar count was clicked', () => {
  const update = renderSection(empty)
  act(() => glowNativeChatComposer(botUpNextGlowScope(bot.id)))
  expect(scrollIntoView).not.toHaveBeenCalled()

  update(loaded)

  expect(scrollIntoView).toHaveBeenCalledTimes(1)
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
})

it('does not scroll to suggestions that arrive after the glow ended', () => {
  const update = renderSection(empty)
  act(() => glowNativeChatComposer(botUpNextGlowScope(bot.id)))
  act(() => vi.advanceTimersByTime(NATIVE_CHAT_COMPOSER_GLOW_MS))

  update(loaded)

  expect(scrollIntoView).not.toHaveBeenCalled()
})
