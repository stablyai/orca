// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { BotChatTreeChat, BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import { BotChatStatusSlot } from '../chats/BotChatOriginIcon'
import { BotUsageLimitStopsContext, indexUsageLimitStops } from '../core/use-bot-usage-limit-stops'
import { BotChatLine, BotChatTreeGroup } from './BotChatTreeGroup'
import { BotChatTreeWorkerRow } from './BotChatTreeWorkerRow'

const BOT = stampBotHost('local', makeTestBot({ id: 'bot-1', name: 'Builder' }))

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
    expect(slot.container.querySelector('[data-agent-spinner]')).not.toBeNull()
    slot.rerender(
      <TooltipProvider>
        <BotChatStatusSlot chat={withFinished} />
      </TooltipProvider>
    )
    expect(slot.container.querySelector('[data-agent-spinner]')).toBeNull()
    expect(slot.container.querySelector('.bg-agent-question')).toBeNull()
    cleanup()

    const noop = () => {}
    const group = render(
      <TooltipProvider>
        <BotChatTreeGroup bot={BOT} chat={withRunning} unfolded onFold={noop} loadMore={noop} />
      </TooltipProvider>
    )
    const parentRow = () => group.container.querySelector('.group\\/bot-chat')!
    expect(parentRow().querySelector('[data-agent-spinner]')).not.toBeNull()
    expect(parentRow().textContent).toContain('1 running')

    group.rerender(
      <TooltipProvider>
        <BotChatTreeGroup bot={BOT} chat={withFinished} unfolded onFold={noop} loadMore={noop} />
      </TooltipProvider>
    )
    expect(parentRow().querySelector('[data-agent-spinner]')).toBeNull()
    expect(parentRow().textContent).not.toContain('running')
  })

  it('shows Waiting for you in both icon and status text when needs-you coexists with replying or background wait', () => {
    const noop = () => {}
    const replyingWithWaitingWorker = chat({
      live: 'replying',
      running: [worker('w1', 'needs-you')],
      runningTotal: 1
    })
    const bgWaitWithWaitingWorker = chat({
      live: 'replying',
      waitsOnBackground: true,
      running: [worker('w1', 'needs-you')],
      runningTotal: 1
    })
    const bgWaitOnly = chat({
      live: 'replying',
      waitsOnBackground: true
    })
    const bgWaitWithRunningWorker = chat({
      live: 'replying',
      waitsOnBackground: true,
      running: [worker('w1', 'running')],
      runningTotal: 1
    })

    const group = render(
      <TooltipProvider>
        <BotChatTreeGroup
          bot={BOT}
          chat={replyingWithWaitingWorker}
          unfolded={false}
          onFold={noop}
          loadMore={noop}
        />
      </TooltipProvider>
    )
    expect(group.container.querySelector('.bg-agent-question')).not.toBeNull()
    expect(group.container.textContent).toContain('Waiting for you')
    expect(group.container.textContent).not.toContain('Replying')

    group.rerender(
      <TooltipProvider>
        <BotChatTreeGroup
          bot={BOT}
          chat={bgWaitWithWaitingWorker}
          unfolded={false}
          onFold={noop}
          loadMore={noop}
        />
      </TooltipProvider>
    )
    expect(group.container.querySelector('.bg-agent-question')).not.toBeNull()
    expect(group.container.textContent).toContain('Waiting for you')
    expect(group.container.textContent).not.toContain('Waiting on its background task')

    // Preserves #85010 background-wait icon and copy when nothing needs you and no worker runs.
    group.rerender(
      <TooltipProvider>
        <BotChatTreeGroup
          bot={BOT}
          chat={bgWaitOnly}
          unfolded={false}
          onFold={noop}
          loadMore={noop}
        />
      </TooltipProvider>
    )
    expect(group.container.querySelector('[data-agent-spinner]')).toBeNull()
    expect(group.container.querySelector('svg.text-agent-working-text')).not.toBeNull()
    expect(group.container.textContent).toContain('Waiting on its background task')

    // Actively running subchat worker promotes the corner badge to the working spinner.
    group.rerender(
      <TooltipProvider>
        <BotChatTreeGroup
          bot={BOT}
          chat={bgWaitWithRunningWorker}
          unfolded={false}
          onFold={noop}
          loadMore={noop}
        />
      </TooltipProvider>
    )
    expect(group.container.querySelector('[data-agent-spinner]')).not.toBeNull()
    cleanup()

    const line = render(<BotChatLine bot={BOT} chat={replyingWithWaitingWorker} folded={false} />)
    expect(line.container.textContent).toBe('Waiting for you')
    line.rerender(<BotChatLine bot={BOT} chat={bgWaitWithWaitingWorker} folded={false} />)
    expect(line.container.textContent).toBe('Waiting for you')
    line.rerender(<BotChatLine bot={BOT} chat={bgWaitOnly} folded={false} />)
    expect(line.container.textContent).toBe('Waiting on its background task')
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

  it('shows stopped for active host-matched workers, ignores same-ID remote twins, and never stops settled finished workers', () => {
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
    const finishedWorker = worker('w-done', 'done', { worktreeId: 'wt-shared', settledAt: 2 })
    const finishedLocalChat = chat({
      finished: [finishedWorker],
      finishedTotal: 1
    })

    const view = render(
      <BotUsageLimitStopsContext.Provider value={stopIndex}>
        <TooltipProvider>
          <BotChatStatusSlot chat={stoppedLocalChat} />
        </TooltipProvider>
      </BotUsageLimitStopsContext.Provider>
    )
    expect(view.container.querySelector('[data-agent-spinner]')).toBeNull()
    expect(view.container.querySelector('svg.text-status-warning')).not.toBeNull()

    view.rerender(
      <BotUsageLimitStopsContext.Provider value={stopIndex}>
        <TooltipProvider>
          <BotChatStatusSlot chat={activeRemoteChat} />
        </TooltipProvider>
      </BotUsageLimitStopsContext.Provider>
    )
    expect(view.container.querySelector('[data-agent-spinner]')).not.toBeNull()
    expect(view.container.querySelector('svg.text-status-warning')).toBeNull()

    view.rerender(
      <BotUsageLimitStopsContext.Provider value={stopIndex}>
        <TooltipProvider>
          <BotChatStatusSlot chat={finishedLocalChat} />
        </TooltipProvider>
      </BotUsageLimitStopsContext.Provider>
    )
    expect(view.container.querySelector('[data-agent-spinner]')).toBeNull()
    expect(view.container.querySelector('svg.text-status-warning')).toBeNull()

    cleanup()
    const unreachableWorker = worker('w-unreachable', 'unreachable', { worktreeId: 'wt-shared' })
    const askingBotWorker = worker('w-asking-bot', 'asking-bot', { worktreeId: 'wt-shared' })
    const settledRunningWorker = worker('w-settled-run', 'running', {
      worktreeId: 'wt-shared',
      settledAt: 2
    })
    const activeStoppedWorker = worker('w-active-stop', 'running', { worktreeId: 'wt-shared' })

    const workerRow = render(
      <BotUsageLimitStopsContext.Provider value={stopIndex}>
        <TooltipProvider>
          <BotChatTreeWorkerRow bot={BOT} worker={finishedWorker} chat="Claude Chat" settled />
        </TooltipProvider>
      </BotUsageLimitStopsContext.Provider>
    )
    expect(workerRow.container.querySelector('svg.text-status-warning')).toBeNull()

    for (const nonStopped of [unreachableWorker, askingBotWorker, settledRunningWorker]) {
      workerRow.rerender(
        <BotUsageLimitStopsContext.Provider value={stopIndex}>
          <TooltipProvider>
            <BotChatTreeWorkerRow bot={BOT} worker={nonStopped} chat="Claude Chat" />
          </TooltipProvider>
        </BotUsageLimitStopsContext.Provider>
      )
      expect(workerRow.container.querySelector('svg.text-status-warning')).toBeNull()
    }

    // Even a malformed running-like entry in the finished section never shows a stopped mark when marked settled.
    workerRow.rerender(
      <BotUsageLimitStopsContext.Provider value={stopIndex}>
        <TooltipProvider>
          <BotChatTreeWorkerRow bot={BOT} worker={activeStoppedWorker} chat="Claude Chat" settled />
        </TooltipProvider>
      </BotUsageLimitStopsContext.Provider>
    )
    expect(workerRow.container.querySelector('svg.text-status-warning')).toBeNull()

    // Active unsettled running worker in the stopped workspace DOES show the stopped gauge.
    workerRow.rerender(
      <BotUsageLimitStopsContext.Provider value={stopIndex}>
        <TooltipProvider>
          <BotChatTreeWorkerRow bot={BOT} worker={activeStoppedWorker} chat="Claude Chat" />
        </TooltipProvider>
      </BotUsageLimitStopsContext.Provider>
    )
    expect(workerRow.container.querySelector('svg.text-status-warning')).not.toBeNull()
  })
})
