// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  BotChatTreeChat,
  BotChatTreeWorker
} from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import { BotChatStatusSlot } from '../chats/BotChatOriginIcon'
import { BotUsageLimitStopsContext, indexUsageLimitStops } from '../core/use-bot-usage-limit-stops'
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

afterEach(cleanup)

describe('BotChatStatusSlot, BotChatLine, and BotChatTreeGroup live badges', () => {
  it('shows a working spinner while an idle parent chat has a running worker, and clears once finished', () => {
    const withRunning = chat({
      live: 'idle',
      running: [worker('w1', 'running')],
      runningTotal: 1
    })
    const withFinished = chat({
      live: 'idle',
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

    const noop = () => {}
    const group = render(
      <TooltipProvider>
        <BotChatTreeGroup bot={BOT} chat={withRunning} unfolded onFold={noop} loadMore={noop} />
      </TooltipProvider>
    )
    const parentRow = () => group.container.querySelector('.group\\/bot-chat')!
    expect(parentRow().querySelector('.agent-working-spinner')).not.toBeNull()
    expect(parentRow().textContent).toContain('1 running')

    group.rerender(
      <TooltipProvider>
        <BotChatTreeGroup bot={BOT} chat={withFinished} unfolded onFold={noop} loadMore={noop} />
      </TooltipProvider>
    )
    expect(parentRow().querySelector('.agent-working-spinner')).toBeNull()
    expect(parentRow().textContent).not.toContain('running')
  })

  it('shows the Needs you dot and Waiting for you when an item is needs_you, and clears when resolved', () => {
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
    const view = render(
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
    expect(view.container.querySelector('.bg-agent-question')).not.toBeNull()
    expect(view.container.textContent).toContain('Waiting for you')

    view.rerender(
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
    expect(view.container.querySelector('.bg-agent-question')).toBeNull()
    expect(view.container.textContent).not.toContain('Waiting for you')

    cleanup()
    const line = render(<BotChatLine bot={BOT} chat={askingItemChat} folded />)
    expect(line.container.textContent).toBe('Waiting for you')
  })

  it('shows stopped (not working) for host-matched usage-limit-stopped workers and ignores same-ID workers on other hosts', () => {
    const stopIndex = indexUsageLimitStops(
      [
        {
          sessionId: 's-worker',
          workspaceId: 'wt-shared',
          agent: 'claude',
          name: 'w1',
          at: 1_800_000_060_000,
          auto: true
        }
      ],
      'local'
    )
    const stoppedLocalChat = chat({
      running: [worker('w1', 'running', { worktreeId: 'wt-shared' })],
      runningTotal: 1
    })
    const activeRemoteChat = chat({
      running: [worker('w2', 'running', { worktreeId: 'wt-shared', hostId: 'runtime:env-1' })],
      runningTotal: 1
    })

    const view = render(
      <BotUsageLimitStopsContext.Provider value={stopIndex}>
        <TooltipProvider>
          <BotChatStatusSlot chat={stoppedLocalChat} />
        </TooltipProvider>
      </BotUsageLimitStopsContext.Provider>
    )
    expect(view.container.querySelector('.agent-working-spinner')).toBeNull()
    expect(view.container.querySelector('svg.text-status-warning')).not.toBeNull()

    view.rerender(
      <BotUsageLimitStopsContext.Provider value={stopIndex}>
        <TooltipProvider>
          <BotChatStatusSlot chat={activeRemoteChat} />
        </TooltipProvider>
      </BotUsageLimitStopsContext.Provider>
    )
    expect(view.container.querySelector('.agent-working-spinner')).not.toBeNull()
    expect(view.container.querySelector('svg.text-status-warning')).toBeNull()
  })
})
