// @vitest-environment happy-dom
// The race these guard: a fade left pending when its chat is hidden replays when the chat shows.
import { Activity, createElement, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { NativeChatBotUpdateFold } from './NativeChatBotUpdateFold'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const update = (id: string, text: string): NativeChatMessage => ({
  id,
  role: 'user',
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text }]
})
const A = update('a', 'Alpha')
const B = update('b', 'Beta')
const C = update('c', 'Gamma')

type FoldProps = Partial<ComponentProps<typeof NativeChatBotUpdateFold>>

function mountFold(first: readonly NativeChatMessage[], props: FoldProps = {}) {
  const tree = (updates: readonly NativeChatMessage[], mode: 'visible' | 'hidden') => {
    const fold = createElement(NativeChatBotUpdateFold, {
      foldKey: 'fold',
      renderUpdate: () => null,
      ...props,
      updates
    })
    const pane = { mode, children: fold }
    return createElement(Activity, pane)
  }
  const view = render(tree(first, 'visible'))
  const part = (name: string) =>
    view.container.querySelector(`[data-native-chat-bot-fold-${name}]`)!
  return {
    part,
    show: (updates: readonly NativeChatMessage[], mode: 'visible' | 'hidden' = 'visible') =>
      view.rerender(tree(updates, mode)),
    /** Lands an arrival at the end of the calm interval. */
    land: (updates: readonly NativeChatMessage[]) => {
      view.rerender(tree(updates, 'visible'))
      act(() => vi.advanceTimersByTime(1500))
    },
    fades: () => ({
      count: part('count').classList.contains('animate-in'),
      line: part('line').classList.contains('animate-in'),
      outgoing: view.container.querySelector('.native-chat-bot-fold-outgoing')?.textContent ?? null
    })
  }
}

const STILL = { count: false, line: false, outgoing: null }

it('mounts settled history without a fade', () => {
  expect(mountFold([A, B]).fades()).toEqual(STILL)
})

it('fades a live update once, and stays still when its chat is hidden and shown', () => {
  const fold = mountFold([A, B])
  fold.land([A, B, C])
  expect(fold.part('count').textContent).toBe('3 updates')
  expect(fold.part('line').textContent).toBe('Gamma')
  expect(fold.fades()).toEqual({ count: true, line: true, outgoing: 'Beta' })

  fireEvent.animationEnd(fold.part('count'))
  expect(fold.fades()).toEqual({ count: false, line: true, outgoing: 'Beta' })
  fireEvent.animationEnd(fold.part('line'))
  expect(fold.fades()).toEqual(STILL)

  fold.show([A, B, C], 'hidden')
  fold.show([A, B, C])
  expect(fold.fades()).toEqual(STILL)
})

it('drops a fade cut off by hiding its chat', () => {
  const fold = mountFold([A, B])
  fold.land([A, B, C])
  expect(fold.fades()).toEqual({ count: true, line: true, outgoing: 'Beta' })
  fold.show([A, B, C], 'hidden')
  fold.show([A, B, C])
  expect(fold.fades()).toEqual(STILL)
})

it('fades only the part that changed', () => {
  const fold = mountFold([A, B])
  fold.land([A, C])
  expect(fold.fades()).toEqual({ count: false, line: true, outgoing: 'Beta' })
  fold.land([A, B, C])
  expect(fold.fades()).toEqual({ count: true, line: false, outgoing: null })
  fold.land([A, B, { ...C }])
  expect(fold.fades()).toEqual(STILL)
})

it('keeps the line still while the fold fades in over the row it replaces', () => {
  const fold = mountFold([A, B], { arriving: true })
  fold.land([A, C])
  expect(fold.part('line').textContent).toBe('')
  expect(fold.fades()).toEqual(STILL)
})
