// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, render as mount, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { BotChatTreeWorker } from '../../../../shared/bots/bot-chat-tree'
import type { OrchestrationSessionWorker } from '../../../../shared/orchestration-session-workers'

// The focused chat's workers, as its host read reports them.
const chat = vi.hoisted(() => {
  const workers: OrchestrationSessionWorker[] = []
  return { workers }
})
vi.mock('@/lib/focused-chat-workers', () => ({
  useFocusedChatWorkers: () => ({
    tab: { id: 'tab', label: 'Planning', customLabel: null },
    target: { kind: 'local' },
    workers: chat.workers
  })
}))

import { ChatWorkersActivity } from './ChatWorkersActivity'
import { BotChatTreeWorkerRow } from './BotChatTreeWorkerRow'

const render = (ui: React.ReactElement) => mount(ui, { wrapper: TooltipProvider })

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

function worker(
  dispatchId: string,
  title: string,
  extra: Partial<OrchestrationSessionWorker> = {}
): OrchestrationSessionWorker {
  return {
    dispatchId,
    taskId: `task-${dispatchId}`,
    runId: 'run',
    title,
    agent: null,
    state: 'working',
    liveness: 'live',
    host: 'local',
    worktreeId: null,
    address: `term:${dispatchId}`,
    paneKey: null,
    chatSessionId: null,
    startedAt: 0,
    settledAt: null,
    ...extra
  }
}

function showWorkers(...workers: OrchestrationSessionWorker[]): React.JSX.Element {
  chat.workers = workers
  return <ChatWorkersActivity />
}

const button = (name: string): HTMLElement => screen.getByRole('button', { name })
const description = (name: string): string | null | undefined => {
  const id = button(name).getAttribute('aria-describedby')
  return id ? document.getElementById(id)?.textContent : null
}

it('keeps focus on a worker whose focused Stop goes as it ends and moves to Completed', async () => {
  const view = render(showWorkers(worker('w1', 'Fix login'), worker('w2', 'Write docs')))
  act(() => button('Stop Fix login').focus())
  view.rerender(
    showWorkers(
      worker('w1', 'Fix login', { state: 'completed', settledAt: 5_000 }),
      worker('w2', 'Write docs')
    )
  )
  await act(async () => {})
  expect(screen.getByRole('heading', { name: 'Completed' })).toBeTruthy()
  expect(document.activeElement).toBe(button('Fix login, done'))
})

it('keeps focus on a worker row React moves within its section (control)', async () => {
  const view = render(showWorkers(worker('w1', 'Fix login'), worker('w2', 'Write docs')))
  act(() => button('Fix login, running').focus())
  const row = button('Fix login, running').parentElement!
  const moves: Node[] = []
  const watch = new MutationObserver((records) =>
    records.forEach((record) => moves.push(...record.removedNodes))
  )
  watch.observe(row.parentElement!, { childList: true })
  // React keeps Write docs in place and moves Fix login after it.
  view.rerender(showWorkers(worker('w2', 'Write docs'), worker('w1', 'Fix login')))
  await act(async () => {})
  watch.disconnect()
  expect(moves).toContain(row)
  expect(document.activeElement).toBe(button('Fix login, running'))
})

it('leaves focus on the page when code blurs a worker row that stayed in place', async () => {
  render(showWorkers(worker('w1', 'Fix login'), worker('w2', 'Write docs')))
  act(() => button('Fix login, running').focus())
  act(() => button('Fix login, running').blur())
  await act(async () => {})
  expect(document.activeElement).toBe(document.body)
})

it('names each recorded worker with its own state and describes what tells it apart', () => {
  render(
    showWorkers(
      worker('w1', 'Busy'),
      worker('w2', 'Permit', { activity: 'blocked' }),
      worker('w3', 'Ask', { pendingQuestion: true }),
      worker('w4', 'Lost', { state: 'unverifiable' }),
      worker('w5', 'Halted', { state: 'stopped', settledAt: 5_000 }),
      worker('w6', 'Broke', { state: 'failed', settledAt: 5_000 }),
      worker('w7', 'Fine', { state: 'completed', settledAt: 5_000 })
    )
  )
  for (const name of [
    'Busy, running',
    'Permit, needs permission',
    'Ask, waiting',
    'Lost, unconfirmed',
    'Halted, interrupted',
    'Broke, failed',
    'Fine, done'
  ]) {
    expect(button(name)).toBeTruthy()
  }
  expect(description('Ask, waiting')).toBe('Asked Planning a question · Started in Planning')
  expect(description('Busy, running')).toBe('Started in Planning')
  // Named unconfirmed, it is never described as idle.
  expect(description('Lost, unconfirmed')).toBe('Started in Planning')
})

it('keeps a running worker named the same while its time ticks', () => {
  vi.useFakeTimers({ now: 60_000 })
  render(showWorkers(worker('w1', 'Busy', { startedAt: 0 })))
  const row = button('Busy, running')
  const before = row.textContent
  act(() => {
    vi.advanceTimersByTime(3_000)
  })
  expect(row.textContent).not.toBe(before)
  expect(row.getAttribute('aria-label')).toBe('Busy, running')
})

const bot = makeTestBot({ id: 'b1', name: 'Scout', hostId: 'local' })

function treeWorker(
  title: string,
  state: BotChatTreeWorker['state'],
  extra: Partial<BotChatTreeWorker> = {}
): BotChatTreeWorker {
  return { key: title, title, state, startedAt: 0, branch: 'feat/login', ...extra }
}

it('names a bot chat tree worker with its state and describes its chat and branch', () => {
  render(
    <>
      <BotChatTreeWorkerRow bot={bot} chat="Planning" worker={treeWorker('Needs', 'needs-you')} />
      <BotChatTreeWorkerRow bot={bot} chat="Planning" worker={treeWorker('Asks', 'asking-bot')} />
      <BotChatTreeWorkerRow
        bot={bot}
        chat="Planning"
        showChat
        worker={treeWorker('Gone', 'unreachable')}
      />
      <BotChatTreeWorkerRow
        bot={bot}
        chat="Planning"
        worker={treeWorker('Waits', 'running', { waitsOnBackground: true })}
      />
    </>
  )
  expect(button('Needs, needs you')).toBeTruthy()
  expect(button('Asks, waiting')).toBeTruthy()
  expect(button('Waits, waiting')).toBeTruthy()
  // What its meta line says stays in the description; ticking time never does.
  expect(description('Gone, unconfirmed')).toBe('Status unknown · Planning · feat/login')
  expect(description('Asks, waiting')).toBe('Asking Scout · feat/login')
  expect(description('Waits, waiting')).toBe('Waiting on its background task · feat/login')
  expect(description('Needs, needs you')).toBe('feat/login')
})

/** The Chats tab: its gear shows above the rows only offline, outside the fieldset that disables them. */
function ChatsTab({ offline }: { offline: boolean }): React.JSX.Element {
  return (
    <div data-bot-chats-panel="">
      {offline ? (
        <button type="button" data-bot-panel-gear="">
          Settings
        </button>
      ) : null}
      <fieldset disabled={offline}>
        <BotChatTreeWorkerRow
          bot={bot}
          chat="Planning"
          showChat
          worker={treeWorker('Busy', 'running', { dispatchId: 'd1' })}
        />
      </fieldset>
    </div>
  )
}

it("moves a searched worker row's focus to the Chats tab's gear when its host goes offline", async () => {
  const view = render(<ChatsTab offline={false} />)
  act(() => button('Busy, running').focus())
  view.rerender(<ChatsTab offline />)
  await act(async () => {})
  expect(document.activeElement).toBe(button('Settings'))
})
