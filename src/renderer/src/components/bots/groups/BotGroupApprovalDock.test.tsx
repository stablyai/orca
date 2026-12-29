// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import type { BotGroup, BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  aggregateAsyncQuestionsWithSteps,
  asyncQuestionOccurrenceId,
  asyncQuestionSourceScope,
  scanPendingAsks
} from '../../../../../shared/native-chat/input/native-chat-ask'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../../../../shared/native-chat/input/questions/codex-async-question-input'
import {
  selectBotLinkPrompt,
  useBotLinkItemTarget
} from '@/lib/agent-session/open/bot-link-item-target'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../native-chat/pane/ownership/native-chat-view-memory'
import { BotGroupApprovalDock } from './BotGroupApprovalDock'
import { SessionNeedRow } from '../needs-you/BotSessionNeedRow'
import type { BotGroupSession } from './BotGroupSessionReader'

const needRowMocks = vi.hoisted(() => ({
  awaiting: { itemId: 'row-b', text: 'Ship it?' } as { itemId: string; text: string } | undefined
}))

vi.mock('../needs-you/use-bot-session-prompt', () => ({
  useBotSessionPrompt: () => ({ prompt: null, respond: vi.fn(), holds: () => false })
}))
vi.mock('../../native-chat/prompts/use-structured-agent-session-async-question-skip', () => ({
  useStructuredAgentSessionAsyncQuestionSkip: () => ({
    awaiting: needRowMocks.awaiting,
    save: vi.fn()
  })
}))

vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children
  }: {
    value: string
    onValueChange: (value: string) => void
    children: React.ReactNode
  }) => (
    <select value={value} onChange={(event) => onValueChange(event.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  )
}))

const TAB = { tabId: 'tab-dock', worktreeId: 'wt-dock' }
const NO_MESSAGES: readonly BotGroupMessage[] = []
const BOTS = [makeTestBot({ id: 'bot-b', name: 'B' }), makeTestBot({ id: 'bot-a', name: 'A' })]
const GROUP = {
  members: [
    { botId: 'bot-b', sessionId: 'bot-group-member-b' },
    { botId: 'bot-a', sessionId: 'bot-group-member-a' }
  ],
  replyMode: { kind: 'mentions' },
  remoteMembers: []
} as unknown as Pick<BotGroup, 'members' | 'replyMode' | 'remoteMembers'>

function asyncAsk(id: string, titles: string[]): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    timestamp: 1,
    source: 'transcript',
    blocks: [
      {
        type: 'tool-call',
        name: CODEX_ASYNC_QUESTION_TOOL,
        callId: `call-${id}`,
        input: { questions: titles.map((title) => ({ title, options: ['Yes', 'No'] })) }
      }
    ]
  }
}

function sessionFor(sessionId: string, messages: NativeChatMessage[]): BotGroupSession {
  const scan = scanPendingAsks(messages)
  const sourceScope = asyncQuestionSourceScope({
    kind: 'journal',
    agent: 'codex',
    sessionId,
    epoch: 'epoch-1'
  })
  const hidden = new Set(
    scan.contributors
      .filter((row) => row.sourceRowId === 'row-x')
      .map((row) => asyncQuestionOccurrenceId(sourceScope, row))
  )
  const { prompt, stepForRow } = aggregateAsyncQuestionsWithSteps(
    scan.contributors,
    sourceScope,
    hidden
  )
  return {
    prompts: [],
    asyncQuestion: prompt
      ? {
          prompt,
          stepForRow,
          dismiss: vi.fn(),
          ownerKey: `${sessionId}-owner`,
          answerPending: false
        }
      : null,
    submissions: [],
    answerCards: [],
    isWorking: false
  } as unknown as BotGroupSession
}

const FULL_B_MESSAGES = [
  asyncAsk('row-a', ['Ship it?', 'Which build?']),
  asyncAsk('row-x', ['Hidden question?']),
  asyncAsk('row-b', ['Ship it?', 'Which channel?'])
]
const SIMPLE_A_MESSAGES = [asyncAsk('row-a', ['Other member?'])]
const PARTIAL_B_MESSAGES = [asyncAsk('row-a', ['Ship it?', 'Which build?'])]

function dock(
  sessions: ReadonlyMap<string, BotGroupSession>,
  isVisible = true,
  isFocusedGroup = true,
  needOpen?: () => void | boolean | Promise<boolean>
): React.JSX.Element {
  return (
    <NativeChatViewTabContext value={TAB}>
      <TooltipProvider>
        {needOpen ? (
          <div data-testid="need-row">
            <SessionNeedRow
              bot={BOTS[0]!}
              needKey="need"
              title="Member B"
              sessionId="bot-group-member-b"
              onOpen={needOpen}
              onApproval={() => {}}
            />
          </div>
        ) : null}
        <BotGroupApprovalDock
          group={GROUP}
          messages={NO_MESSAGES}
          sessions={sessions}
          bots={BOTS}
          post={async () => null}
          isPosting={false}
          onError={() => {}}
          isVisible={isVisible}
          isFocusedGroup={isFocusedGroup}
        />
      </TooltipProvider>
    </NativeChatViewTabContext>
  )
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function clickNeedRow(): void {
  act(() => {
    within(screen.getByTestId('need-row')).getAllByRole('button')[0]!.click()
  })
}

const stepText = (): string =>
  screen.getByTestId('native-chat-question-card-title').closest('[role="group"]')?.textContent ?? ''

const optionRows = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')
]

beforeEach(() => {
  useBotLinkItemTarget.setState({ target: null, prompt: null })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: view memory reads only the tab id.
  useAppStore.setState({ unifiedTabsByWorktree: { [TAB.worktreeId]: [{ id: TAB.tabId } as Tab] } })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  releaseNativeChatViewTabs([TAB.tabId])
})

describe('BotGroupApprovalDock async question jump', () => {
  it('jumps to the clicked row step, keeps earlier picks, and jumps again on repeat clicks', () => {
    vi.useFakeTimers()
    const sessions = new Map([
      ['bot-group-member-b', sessionFor('bot-group-member-b', FULL_B_MESSAGES)],
      ['bot-group-member-a', sessionFor('bot-group-member-a', SIMPLE_A_MESSAGES)]
    ])
    render(dock(sessions))
    expect(stepText()).toContain('1 of 4')

    // Pick an option on step 1: its 200ms auto-advance must not skip the jump target.
    act(() => optionRows()[0]!.click())
    act(() => {
      selectBotLinkPrompt('bot-group-member-b', undefined, 'row-b')
    })
    expect(stepText()).toContain('3 of 4')
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
    act(() => vi.advanceTimersByTime(300))
    expect(stepText()).toContain('3 of 4')

    // Back to the first question: its picked option is still there.
    act(() => screen.getByRole('button', { name: 'Back' }).click())
    act(() => screen.getByRole('button', { name: 'Back' }).click())
    expect(stepText()).toContain('1 of 4')
    expect(optionRows()[0]!.getAttribute('aria-pressed')).toBe('true')

    // A hidden row's link does not jump.
    act(() => {
      selectBotLinkPrompt('bot-group-member-b', undefined, 'row-x')
    })
    expect(stepText()).toContain('1 of 4')

    // Clicking B again is a new object even with the same fields, so it jumps again.
    act(() => {
      selectBotLinkPrompt('bot-group-member-b', undefined, 'row-b')
    })
    expect(stepText()).toContain('3 of 4')
  })

  it('drops an unconsumed jump when the member is switched by hand and does not replay it', () => {
    const partial = new Map([
      ['bot-group-member-b', sessionFor('bot-group-member-b', PARTIAL_B_MESSAGES)],
      ['bot-group-member-a', sessionFor('bot-group-member-a', SIMPLE_A_MESSAGES)]
    ])
    const view = render(dock(partial))
    act(() => {
      selectBotLinkPrompt('bot-group-member-b', undefined, 'row-b')
    })
    expect(stepText()).toContain('1 of 2')

    act(() => {
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'bot-a' } })
    })
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
    expect(screen.getByRole('combobox')).toHaveProperty('value', 'bot-a')

    const full = new Map([
      ['bot-group-member-b', sessionFor('bot-group-member-b', FULL_B_MESSAGES)],
      ['bot-group-member-a', sessionFor('bot-group-member-a', SIMPLE_A_MESSAGES)]
    ])
    view.rerender(dock(full))
    act(() => {
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'bot-b' } })
    })
    expect(stepText()).toContain('1 of 4')
  })

  it('does not jump later when the link arrived while the room was not visible and focused', () => {
    const sessions = new Map([
      ['bot-group-member-b', sessionFor('bot-group-member-b', FULL_B_MESSAGES)],
      ['bot-group-member-a', sessionFor('bot-group-member-a', SIMPLE_A_MESSAGES)]
    ])
    act(() => {
      selectBotLinkPrompt('bot-group-member-b', undefined, 'row-b')
    })
    const view = render(dock(sessions, false, false))
    expect(stepText()).toContain('1 of 4')
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
    view.rerender(dock(sessions, true, true))
    expect(stepText()).toContain('1 of 4')

    // A fresh click once visible and focused still jumps.
    act(() => {
      selectBotLinkPrompt('bot-group-member-b', undefined, 'row-b')
    })
    expect(stepText()).toContain('3 of 4')
  })
  it('does not jump while open is pending, then jumps after an unfocused split pane focuses and opens', async () => {
    const sessions = new Map([
      ['bot-group-member-b', sessionFor('bot-group-member-b', FULL_B_MESSAGES)],
      ['bot-group-member-a', sessionFor('bot-group-member-a', SIMPLE_A_MESSAGES)]
    ])
    const gate = deferred<boolean>()
    const view = render(dock(sessions, true, false, () => gate.promise))
    expect(stepText()).toContain('1 of 4')
    clickNeedRow()
    expect(stepText()).toContain('1 of 4')
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
    view.rerender(dock(sessions, true, true, () => gate.promise))
    expect(stepText()).toContain('1 of 4')
    await act(async () => {
      gate.resolve(true)
    })
    expect(stepText()).toContain('3 of 4')
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
  })

  it('does not jump or keep a pending jump when open fails', async () => {
    const sessions = new Map([
      ['bot-group-member-b', sessionFor('bot-group-member-b', FULL_B_MESSAGES)],
      ['bot-group-member-a', sessionFor('bot-group-member-a', SIMPLE_A_MESSAGES)]
    ])
    render(dock(sessions, true, true, () => Promise.resolve(false)))
    clickNeedRow()
    await act(async () => {})
    expect(stepText()).toContain('1 of 4')
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
  })

  it('clears pendingJump when asyncItemId is cleared and keeps the selected member', () => {
    const partial = new Map([
      ['bot-group-member-b', sessionFor('bot-group-member-b', PARTIAL_B_MESSAGES)],
      ['bot-group-member-a', sessionFor('bot-group-member-a', SIMPLE_A_MESSAGES)]
    ])
    const view = render(dock(partial))
    act(() => {
      selectBotLinkPrompt('bot-group-member-b', undefined, 'row-b')
    })
    expect(stepText()).toContain('1 of 2')
    expect(screen.getByRole('combobox')).toHaveProperty('value', 'bot-b')
    act(() => {
      selectBotLinkPrompt('bot-group-member-b', undefined)
    })
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
    expect(screen.getByRole('combobox')).toHaveProperty('value', 'bot-b')

    const full = new Map([
      ['bot-group-member-b', sessionFor('bot-group-member-b', FULL_B_MESSAGES)],
      ['bot-group-member-a', sessionFor('bot-group-member-a', SIMPLE_A_MESSAGES)]
    ])
    view.rerender(dock(full))
    expect(stepText()).toContain('1 of 4')
    expect(screen.getByRole('combobox')).toHaveProperty('value', 'bot-b')
  })

  it('does not publish a late async jump after the user manually switches members', async () => {
    const sessions = new Map([
      ['bot-group-member-b', sessionFor('bot-group-member-b', FULL_B_MESSAGES)],
      ['bot-group-member-a', sessionFor('bot-group-member-a', SIMPLE_A_MESSAGES)]
    ])
    const gate = deferred<boolean>()
    render(dock(sessions, true, true, () => gate.promise))
    expect(stepText()).toContain('1 of 4')

    clickNeedRow()
    expect(screen.getByRole('combobox')).toHaveProperty('value', 'bot-b')
    act(() => {
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'bot-a' } })
    })
    expect(screen.getByRole('combobox')).toHaveProperty('value', 'bot-a')
    expect(stepText()).toContain('Other member?')

    await act(async () => {
      gate.resolve(true)
    })
    expect(screen.getByRole('combobox')).toHaveProperty('value', 'bot-a')
    expect(stepText()).toContain('Other member?')
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
  })

  it('clears a dropped shared asyncItemId so remounting does not revive the old jump', () => {
    const partial = new Map([
      ['bot-group-member-b', sessionFor('bot-group-member-b', PARTIAL_B_MESSAGES)],
      ['bot-group-member-a', sessionFor('bot-group-member-a', SIMPLE_A_MESSAGES)]
    ])
    const view = render(dock(partial))
    act(() => {
      selectBotLinkPrompt('bot-group-member-b', undefined, 'row-b')
    })
    expect(stepText()).toContain('1 of 2')
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined,
      asyncItemId: 'row-b'
    })
    view.rerender(dock(partial, false, false))
    expect(useBotLinkItemTarget.getState().prompt).toEqual({
      sessionId: 'bot-group-member-b',
      itemId: undefined
    })
    view.unmount()

    const full = new Map([
      ['bot-group-member-b', sessionFor('bot-group-member-b', FULL_B_MESSAGES)],
      ['bot-group-member-a', sessionFor('bot-group-member-a', SIMPLE_A_MESSAGES)]
    ])
    render(dock(full, true, true))
    expect(stepText()).toContain('1 of 4')
  })
})
