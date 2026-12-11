// @vitest-environment happy-dom
// A chat row's second line is never empty, so every row is the same height, and it names a teammate's chat.
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat, BotChatTreeWorker } from '../../../../shared/bots/bot-chat-tree'
import { BotChatStatusSlot } from './BotChatOriginIcon'
import { BotChatLine, BotChatTreeGroup } from './BotChatTreeGroup'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reads only id, name and hostId.
const BOT = { id: 'bot-1', name: 'Builder', hostId: 'local' } as unknown as Bot
const chat = (extra: Partial<BotChatTreeChat>): BotChatTreeChat => ({
  chatId: 'c1',
  title: 'Claude Chat',
  origin: 'side',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0,
  ...extra
})
const line = (entry: BotChatTreeChat, hidePerson = false) =>
  render(<BotChatLine bot={BOT} chat={entry} folded={false} liveAtEnd hidePerson={hidePerson} />)
    .container.textContent

afterEach(cleanup)

describe('a chat row’s second line', () => {
  it('says a chat with nothing said has no messages yet', () => {
    expect(line(chat({}))).toBe('No messages yet')
  })

  it('names a teammate after the place, unless a person is picked', () => {
    const alice = chat({
      origin: 'slack',
      originLabel: '#releases',
      preview: 'Three new crashes',
      person: { accountId: 'acc-alice', name: 'Alice Park' }
    })
    expect(line(alice)).toBe('#releases · Alice Park · Three new crashes')
    cleanup()
    expect(line(alice, true)).toBe('#releases · Three new crashes')
  })

  it('puts separators only between parts, for a replying chat with nothing said', () => {
    const replying = chat({
      live: 'replying',
      origin: 'slack',
      originLabel: '#orca',
      person: { accountId: 'acc-alice', name: 'Alice Park' }
    })
    expect(line(replying)).toBe('#orca · Alice Park')
    cleanup()
    expect(line(chat({ live: 'replying' }))).toBe('')
  })
})

const worker = (
  key: string,
  state: BotChatTreeWorker['state'],
  extra: Partial<BotChatTreeWorker> = {}
): BotChatTreeWorker => ({
  key,
  title: key,
  state,
  startedAt: 1,
  ...extra
})

describe('BotChatStatusSlot and BotChatTreeGroup live badges', () => {
  it('shows a working spinner while an idle parent chat has a running worker, and clears it as soon as the worker finishes', () => {
    const withRunning = chat({
      live: 'idle',
      running: [worker('w1', 'running')],
      runningTotal: 1
    })
    const withFinished = chat({
      live: 'idle',
      running: [],
      runningTotal: 0,
      finished: [worker('w1', 'done', { settledAt: 2 })],
      finishedTotal: 1
    })

    const slot = render(
      <TooltipProvider>
        <BotChatStatusSlot chat={withRunning} />
      </TooltipProvider>
    )
    expect(slot.container.querySelector('.agent-working-spinner')).not.toBeNull()
    slot.rerender(
      <TooltipProvider>
        <BotChatStatusSlot chat={withFinished} />
      </TooltipProvider>
    )
    expect(slot.container.querySelector('.agent-working-spinner')).toBeNull()
    expect(slot.container.querySelector('.bg-agent-question')).toBeNull()
    cleanup()

    // Unfolded group row: left slot is replaced by the chevron, so line 2 still shows the spinner
    // while running and removes all parent-row spinners once finished.
    const noop = () => {}
    const group = render(
      <TooltipProvider>
        <BotChatTreeGroup
          bot={BOT}
          chat={withRunning}
          unfolded={true}
          onFold={noop}
          loadMore={noop}
        />
      </TooltipProvider>
    )
    const parentRow = () => group.container.querySelector('.group\\/bot-chat')!
    expect(parentRow().querySelector('.agent-working-spinner')).not.toBeNull()
    expect(parentRow().textContent).toContain('1 running')

    group.rerender(
      <TooltipProvider>
        <BotChatTreeGroup
          bot={BOT}
          chat={withFinished}
          unfolded={true}
          onFold={noop}
          loadMore={noop}
        />
      </TooltipProvider>
    )
    expect(parentRow().querySelector('.agent-working-spinner')).toBeNull()
    expect(parentRow().textContent).not.toContain('running')
  })

  it('shows the Needs you dot and Waiting for you when an item is needs_you (folded and unfolded), and clears when resolved', () => {
    const doneWorker = worker('w1', 'done', { settledAt: 2 })
    const askingItemChat = chat({
      live: 'idle',
      itemNeedsYou: true,
      finished: [doneWorker],
      finishedTotal: 1
    })
    const resolvedItemChat = chat({
      live: 'idle',
      finished: [doneWorker],
      finishedTotal: 1
    })

    const noop = () => {}
    // Folded: corner dot on BotChatStatusSlot + Waiting for you on line 2.
    const folded = render(
      <TooltipProvider>
        <BotChatTreeGroup
          bot={BOT}
          chat={askingItemChat}
          unfolded={false}
          onFold={noop}
          loadMore={noop}
        />
      </TooltipProvider>
    )
    expect(folded.container.querySelector('.bg-agent-question')).not.toBeNull()
    expect(folded.container.textContent).toContain('Waiting for you')

    folded.rerender(
      <TooltipProvider>
        <BotChatTreeGroup
          bot={BOT}
          chat={resolvedItemChat}
          unfolded={false}
          onFold={noop}
          loadMore={noop}
        />
      </TooltipProvider>
    )
    expect(folded.container.querySelector('.bg-agent-question')).toBeNull()
    expect(folded.container.textContent).not.toContain('Waiting for you')
    cleanup()

    // Unfolded (`open === true`, left slot is ChevronRight): visible dot + Waiting for you in ChatRowLive.
    const unfolded = render(
      <TooltipProvider>
        <BotChatTreeGroup
          bot={BOT}
          chat={askingItemChat}
          unfolded={true}
          onFold={noop}
          loadMore={noop}
        />
      </TooltipProvider>
    )
    const parentRow = () => unfolded.container.querySelector('.group\\/bot-chat')!
    const visibleDots = () =>
      [...parentRow().querySelectorAll('.bg-agent-question')].filter(
        (dot) => !dot.closest('.invisible')
      )
    expect(visibleDots()).toHaveLength(1)
    expect(parentRow().textContent).toContain('Waiting for you')

    unfolded.rerender(
      <TooltipProvider>
        <BotChatTreeGroup
          bot={BOT}
          chat={resolvedItemChat}
          unfolded={true}
          onFold={noop}
          loadMore={noop}
        />
      </TooltipProvider>
    )
    expect(visibleDots()).toHaveLength(0)
    expect(parentRow().textContent).not.toContain('Waiting for you')
  })
})
