// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BotGroupSideChatAction } from './BotGroupSideChatAction'

type ActionSource = NonNullable<React.ComponentProps<typeof BotGroupSideChatAction>['sideChat']>

const reply = (itemId: string, sequence: number): AgentJournalRenderItem => ({
  itemId,
  revision: 1,
  sequence,
  observedAt: sequence,
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: itemId }] }
})
const ITEMS = [reply('reply', 10)]
const request = () => vi.fn(async () => undefined)

function source(overrides: Partial<ActionSource> = {}): ActionSource {
  return {
    support: { kind: 'known', fork: 'checkpoint' },
    pendingItemId: null,
    contextFloorSequence: 0,
    forkableItemIds: new Set(['reply']),
    latestTurnForkableItemIds: new Set(['reply']),
    inheritedThroughSequence: 0,
    request: request(),
    ...overrides
  }
}

function renderAction(
  sideChat?: ActionSource,
  options: { items?: readonly AgentJournalRenderItem[]; ready?: boolean } = {}
) {
  return render(
    createElement(BotGroupSideChatAction, {
      botName: 'Triage',
      items: options.items ?? ITEMS,
      ready: options.ready ?? true,
      sideChat
    })
  )
}

afterEach(cleanup)

it.each([
  ['no fork support', source({ support: { kind: 'none' } })],
  ['no forkable reply', source({ forkableItemIds: new Set<string>() })],
  ['a reply above the context floor', source({ contextFloorSequence: 10 })],
  ['an unfinished turn', source()]
])('hides the action for %s', (reason, sideChat) => {
  const view = renderAction(sideChat, {
    ready: reason !== 'an unfinished turn'
  })
  expect(view.queryByRole('button')).toBeNull()
})

it.each([
  ['fork support is unknown', source({ support: { kind: 'unknown' } })],
  ['the side chat is already opening', source({ pendingItemId: 'reply' })]
])('disables the action while %s', (_reason, sideChat) => {
  const view = renderAction(sideChat)
  const button = view.getByRole('button', { name: 'Side chat · Triage' })
  expect(button.getAttribute('disabled')).not.toBeNull()
  fireEvent.click(button)
  expect(sideChat.request).not.toHaveBeenCalled()
})

it.each(['checkpoint', 'portable'] as const)(
  'opens a finished reply through a %s fork',
  async (fork) => {
    const sideChat = source({ support: { kind: 'known', fork } })
    const view = renderAction(sideChat)
    const button = view.getByRole('button', { name: 'Side chat · Triage' })
    expect(button.getAttribute('disabled')).toBeNull()
    await act(async () => fireEvent.click(button))
    expect(sideChat.request).toHaveBeenCalledWith('reply', {})
  }
)

it('allows a tip-only agent from the latest turn', async () => {
  const sideChat = source({ support: { kind: 'known', fork: 'tip' } })
  const view = renderAction(sideChat)
  const button = view.getByRole('button', { name: 'Side chat · Triage' })
  await act(async () => fireEvent.click(button))
  expect(sideChat.request).toHaveBeenCalledWith('reply', {})
})

it('hides a tip-only reply after a newer turn has started', () => {
  const view = renderAction(
    source({
      support: { kind: 'known', fork: 'tip' },
      latestTurnForkableItemIds: new Set<string>()
    })
  )
  expect(view.queryByRole('button')).toBeNull()
})

it('allows an inherited tip-only reply through the original-resolution exception', async () => {
  const sideChat = source({
    support: { kind: 'known', fork: 'tip', inheritedOriginal: true },
    latestTurnForkableItemIds: new Set<string>(),
    inheritedThroughSequence: 10
  })
  const view = renderAction(sideChat)
  const button = view.getByRole('button', { name: 'Side chat · Triage' })
  await act(async () => fireEvent.click(button))
  expect(sideChat.request).toHaveBeenCalledWith('reply', {})
})

it('hides an inherited tip-only reply beyond the inherited boundary', () => {
  const view = renderAction(
    source({
      support: { kind: 'known', fork: 'tip', inheritedOriginal: true },
      latestTurnForkableItemIds: new Set<string>(),
      inheritedThroughSequence: 9
    })
  )
  expect(view.queryByRole('button')).toBeNull()
})
