// @vitest-environment happy-dom
import { createRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupOwnerMessageBlocks,
  buildBotGroupThreadForest,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { OrchestrationSessionWorker } from '../../../../shared/orchestration-session-workers'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupThreadTree } from './BotGroupThreadTree'
import type { BotGroupTurnSession } from './bot-group-turn-live-status'

const FIXED_NOW = Date.parse('2026-12-11T16:00:00Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FIXED_NOW)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function ownerMessage(
  id: string,
  sequence: number,
  text: string,
  extra: Partial<BotGroupMessage> = {}
): BotGroupMessage {
  return {
    id,
    sequence,
    groupId: 'group-1',
    createdAt: 1_700_000_000_000 + sequence * 60_000,
    text,
    author: { kind: 'owner' },
    turns: [],
    ...extra
  }
}

function makeTurn(
  operationId: string,
  botId: string,
  botName: string,
  extra: Partial<BotGroupTurn> = {}
): BotGroupTurn {
  return {
    operationId,
    botId,
    botName,
    avatar: null,
    agent: 'codex',
    sessionId: `bot-group-member-${botId}`,
    ...extra
  }
}

function makeRunningSession(operationId: string, startedAt: number): BotGroupTurnSession {
  const items: AgentJournalRenderItem[] = [
    {
      itemId: `turn-item:${operationId}`,
      revision: 1,
      sequence: 1,
      observedAt: startedAt,
      body: {
        kind: 'turn',
        turnId: operationId,
        state: 'running',
        startedAt
      }
    }
  ]
  return {
    groupTurnItems: (requestedOperationId) => (requestedOperationId === operationId ? items : [])
  }
}

function makeWorker(
  dispatchId: string,
  title: string,
  state: OrchestrationSessionWorker['state'],
  startedAt: number,
  agent: string | null = 'codex'
): OrchestrationSessionWorker {
  return {
    dispatchId,
    taskId: `task-${dispatchId}`,
    runId: 'run-1',
    title,
    agent,
    state,
    activity: state === 'working' ? 'working' : 'done',
    liveness: state === 'working' ? 'live' : 'exited',
    host: 'local',
    worktreeId: null,
    paneKey: null,
    chatSessionId: null,
    startedAt,
    settledAt: state === 'working' ? null : startedAt + 30_000
  }
}

function buildOwnerRows(
  messages: readonly BotGroupMessage[]
): ReadonlyMap<string, NativeChatMessage> {
  return new Map(
    messages
      .filter((message) => message.author.kind === 'owner')
      .map((message) => [
        message.id,
        {
          id: message.id,
          role: 'user',
          blocks: botGroupOwnerMessageBlocks(message),
          timestamp: message.createdAt,
          source: 'transcript'
        }
      ])
  )
}

function renderTree({
  messages,
  sessions = new Map(),
  workersByDispatchId = new Map(),
  initialCollapsed = []
}: {
  messages: BotGroupMessage[]
  sessions?: ReadonlyMap<string, BotGroupTurnSession>
  workersByDispatchId?: ReadonlyMap<string, OrchestrationSessionWorker>
  initialCollapsed?: string[]
}) {
  const forest = buildBotGroupThreadForest(messages, [], { maxVisualDepth: 3 })
  const ownerRows = buildOwnerRows(messages)

  function Harness({
    currentMessages,
    currentSessions,
    currentWorkers
  }: {
    currentMessages: BotGroupMessage[]
    currentSessions: ReadonlyMap<string, BotGroupTurnSession>
    currentWorkers: ReadonlyMap<string, OrchestrationSessionWorker>
  }): React.JSX.Element {
    const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(
      () => new Set(initialCollapsed)
    )
    const toggle = (branchId: string): void => {
      setCollapsedIds((prev) => {
        const next = new Set(prev)
        if (next.has(branchId)) {
          next.delete(branchId)
        } else {
          next.add(branchId)
        }
        return next
      })
    }
    return (
      <TooltipProvider delayDuration={0}>
        <BotGroupThreadTree
          forest={buildBotGroupThreadForest(currentMessages, [], { maxVisualDepth: 3 })}
          hostId="local"
          groupId="group-1"
          tabId="tab-1"
          isVisible
          sessions={currentSessions}
          workersByDispatchId={currentWorkers}
          fileContexts={new Map()}
          roomContext={null}
          roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
          roomRows={new BotGroupTranscriptRows()}
          ownerRows={buildOwnerRows(currentMessages)}
          collapsedIds={collapsedIds}
          onToggleCollapse={toggle}
          onStop={() => {}}
          onReplyToMessage={() => {}}
          onReplyToBot={() => {}}
          scrollMessageToTop={() => {}}
        />
      </TooltipProvider>
    )
  }

  void forest
  void ownerRows
  const view = render(
    <Harness
      currentMessages={messages}
      currentSessions={sessions}
      currentWorkers={workersByDispatchId}
    />
  )

  return {
    ...view,
    updateState: (next: {
      messages?: BotGroupMessage[]
      sessions?: ReadonlyMap<string, BotGroupTurnSession>
      workersByDispatchId?: ReadonlyMap<string, OrchestrationSessionWorker>
    }) =>
      view.rerender(
        <Harness
          currentMessages={next.messages ?? messages}
          currentSessions={next.sessions ?? sessions}
          currentWorkers={next.workersByDispatchId ?? workersByDispatchId}
        />
      )
  }
}

describe('BotGroupThreadTree live running spinner and worker waiting status', () => {
  it('shows the bottom-right cutout spinner and live duration while a resident bot turn is actively running, then clears when finished', () => {
    const startedAt = FIXED_NOW - 12_000
    const runningMessages = [
      ownerMessage('root-1', 1, 'Verify the migration lock window', {
        turns: [makeTurn('op-running', 'bot-reviewer', 'Code Reviewer')]
      })
    ]
    const runningSessions = new Map<string, BotGroupTurnSession>([
      ['bot-group-member-bot-reviewer', makeRunningSession('op-running', startedAt)]
    ])

    const view = renderTree({ messages: runningMessages, sessions: runningSessions })
    const turnNode = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-running"]'
    )!

    const avatarSlot = turnNode.querySelector<HTMLElement>('[data-bot-avatar-badge="working"]')
    expect(avatarSlot).not.toBeNull()
    expect(avatarSlot?.querySelector('[data-worktree-card-status-slot]')).not.toBeNull()
    expect(avatarSlot?.querySelector('[data-agent-spinner]')).not.toBeNull()
    expect(turnNode.textContent).toContain('Working for')
    expect(turnNode.querySelector('[data-turn-waiting-workers]')).toBeNull()

    const finishedMessages = [
      ownerMessage('root-1', 1, 'Verify the migration lock window', {
        turns: [
          makeTurn('op-running', 'bot-reviewer', 'Code Reviewer', {
            reply: 'WAL checkpoint stays under 15ms.',
            outcome: 'success',
            durationMs: 14_000
          })
        ]
      })
    ]
    view.updateState({ messages: finishedMessages, sessions: new Map() })

    const settledTurn = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-running"]'
    )!
    expect(settledTurn.querySelector('[data-bot-avatar-badge="working"]')).toBeNull()
    expect(settledTurn.querySelector('[data-agent-spinner]')).toBeNull()
    expect(settledTurn.textContent).toContain('Worked for 14s')
  })

  it('keeps the avatar spinner and renders Waiting for worker… with tooltip details after turn finish, then clears automatically when settled', async () => {
    const startedAt = FIXED_NOW - 45_000
    const messages = [
      ownerMessage('root-worker', 1, 'Run notarization audit', {
        turns: [
          makeTurn('op-wait-1', 'bot-release', 'Release Bot', {
            reply: 'Started the notarization worker.',
            outcome: 'success',
            durationMs: 3_000,
            workerDispatchIds: ['disp-1']
          })
        ]
      })
    ]
    const activeWorkers = new Map<string, OrchestrationSessionWorker>([
      [
        'disp-1',
        makeWorker('disp-1', 'Audit macOS notarization bundle', 'working', startedAt, 'claude')
      ]
    ])

    const view = renderTree({ messages, workersByDispatchId: activeWorkers })
    const turnNode = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-wait-1"]'
    )!

    expect(turnNode.querySelector('[data-bot-avatar-badge="working"]')).not.toBeNull()
    expect(turnNode.querySelector('[data-agent-spinner]')).not.toBeNull()
    const waitingBadge = turnNode.querySelector<HTMLElement>('[data-turn-waiting-workers="1"]')
    expect(waitingBadge).not.toBeNull()
    expect(waitingBadge?.textContent).toBe('Waiting for worker…')

    // Keyboard focus opens the tooltip showing active worker title, role, and elapsed duration.
    act(() => {
      fireEvent.keyDown(document, { key: 'Tab' })
      waitingBadge!.focus()
    })
    await waitFor(() => {
      const tooltip = screen.getByRole('tooltip')
      expect(tooltip.textContent).toContain('Active worker')
      expect(tooltip.textContent).toContain('Audit macOS notarization bundle')
      expect(tooltip.textContent).toContain('Claude')
      expect(tooltip.textContent).toMatch(/\d+s|\d+m/)
    })

    // Settling the dispatch clears both the spinner and the inline waiting label cleanly.
    const settledWorkers = new Map<string, OrchestrationSessionWorker>([
      [
        'disp-1',
        makeWorker('disp-1', 'Audit macOS notarization bundle', 'completed', startedAt, 'claude')
      ]
    ])
    view.updateState({ workersByDispatchId: settledWorkers })

    expect(turnNode.querySelector('[data-bot-avatar-badge="working"]')).toBeNull()
    expect(turnNode.querySelector('[data-agent-spinner]')).toBeNull()
    expect(turnNode.querySelector('[data-turn-waiting-workers]')).toBeNull()
  })

  it('shows Waiting for N workers… for multiple active dispatches while excluding already settled dispatches', async () => {
    const messages = [
      ownerMessage('root-multi', 1, 'Run cross-platform verification', {
        turns: [
          makeTurn('op-wait-multi', 'bot-tests', 'Test Runner', {
            reply: 'Dispatched parallel verification workers.',
            outcome: 'success',
            durationMs: 4_000,
            workerDispatchIds: ['disp-a', 'disp-b', 'disp-settled']
          })
        ]
      })
    ]
    const workers = new Map<string, OrchestrationSessionWorker>([
      [
        'disp-a',
        makeWorker('disp-a', 'Electron desktop smoke suite', 'working', FIXED_NOW - 75_000, 'codex')
      ],
      [
        'disp-b',
        makeWorker(
          'disp-b',
          'SQLite migration replay',
          'unverifiable',
          FIXED_NOW - 28_000,
          'claude'
        )
      ],
      [
        'disp-settled',
        makeWorker('disp-settled', 'Localization check', 'completed', FIXED_NOW - 90_000, 'codex')
      ]
    ])

    const view = renderTree({ messages, workersByDispatchId: workers })
    const turnNode = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-wait-multi"]'
    )!

    const waitingBadge = turnNode.querySelector<HTMLElement>('[data-turn-waiting-workers="2"]')
    expect(waitingBadge).not.toBeNull()
    expect(waitingBadge?.textContent).toBe('Waiting for 2 workers…')

    act(() => {
      fireEvent.keyDown(document, { key: 'Tab' })
      waitingBadge!.focus()
    })
    await waitFor(() => {
      const tooltip = screen.getByRole('tooltip')
      expect(tooltip.textContent).toContain('Active workers (2)')
      expect(tooltip.textContent).toContain('Electron desktop smoke suite')
      expect(tooltip.textContent).toContain('SQLite migration replay')
      expect(tooltip.textContent).not.toContain('Localization check')
    })
  })

  it('synchronizes the bottom-right spinner and accessible label on collapsed ⊕ summary rows for active resident turns and active workers, and clears when settled', () => {
    const messages = [
      ownerMessage('root-running', 1, 'Audit focus restoration', {
        turns: [makeTurn('op-desc-running', 'bot-reviewer', 'Code Reviewer')]
      }),
      ownerMessage('root-worker-parent', 2, 'Run release checks', {
        turns: [
          makeTurn('op-desc-worker', 'bot-tests', 'Test Runner', {
            reply: 'Started Linux and macOS workers.',
            outcome: 'success',
            durationMs: 4_000,
            workerDispatchIds: ['disp-c1', 'disp-c2']
          })
        ]
      }),
      ownerMessage('child-followup', 3, 'Notify when done', {
        displayPlacement: {
          kind: 'attach',
          messageId: 'root-worker-parent',
          operationId: 'op-desc-worker'
        }
      })
    ]

    const sessions = new Map<string, BotGroupTurnSession>([
      ['bot-group-member-bot-reviewer', makeRunningSession('op-desc-running', FIXED_NOW - 15_000)]
    ])
    const workers = new Map<string, OrchestrationSessionWorker>([
      ['disp-c1', makeWorker('disp-c1', 'Linux suite', 'working', FIXED_NOW - 40_000)],
      ['disp-c2', makeWorker('disp-c2', 'macOS suite', 'working', FIXED_NOW - 25_000)]
    ])

    const view = renderTree({
      messages,
      sessions,
      workersByDispatchId: workers,
      initialCollapsed: ['root-running', 'turn:op-desc-worker']
    })

    const ownerCollapsed = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="root-running"] > [data-thread-collapsed-pill]'
    )!
    expect(ownerCollapsed.getAttribute('data-thread-collapsed-active')).toBe('true')
    expect(ownerCollapsed.getAttribute('aria-label')).toBe('Expand You thread, running')
    expect(ownerCollapsed.querySelector('[data-bot-avatar-badge="working"]')).not.toBeNull()
    expect(ownerCollapsed.querySelector('[data-agent-spinner]')).not.toBeNull()
    expect(within(ownerCollapsed).getByText('Running…')).toBeTruthy()

    const botCollapsed = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-desc-worker"] > [data-thread-collapsed-pill]'
    )!
    expect(botCollapsed.getAttribute('data-thread-collapsed-active')).toBe('true')
    expect(botCollapsed.getAttribute('aria-label')).toBe(
      'Expand Test Runner thread, waiting for 2 workers'
    )
    expect(botCollapsed.querySelector('[data-bot-avatar-badge="working"]')).not.toBeNull()
    expect(botCollapsed.querySelector('[data-agent-spinner]')).not.toBeNull()
    expect(within(botCollapsed).getByText('Waiting for 2 workers…')).toBeTruthy()

    // Settle both the running resident turn and the two background workers.
    const settledMessages = [
      ownerMessage('root-running', 1, 'Audit focus restoration', {
        turns: [
          makeTurn('op-desc-running', 'bot-reviewer', 'Code Reviewer', {
            reply: 'Focus restoration verified.',
            outcome: 'success',
            durationMs: 18_000
          })
        ]
      }),
      messages[1]!,
      messages[2]!
    ]
    const settledWorkers = new Map<string, OrchestrationSessionWorker>([
      ['disp-c1', makeWorker('disp-c1', 'Linux suite', 'completed', FIXED_NOW - 40_000)],
      ['disp-c2', makeWorker('disp-c2', 'macOS suite', 'failed', FIXED_NOW - 25_000)]
    ])

    view.updateState({
      messages: settledMessages,
      sessions: new Map(),
      workersByDispatchId: settledWorkers
    })

    const quietOwnerCollapsed = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="root-running"] > [data-thread-collapsed-pill]'
    )!
    expect(quietOwnerCollapsed.getAttribute('data-thread-collapsed-active')).toBeNull()
    expect(quietOwnerCollapsed.getAttribute('aria-label')).toBe('Expand You thread')
    expect(quietOwnerCollapsed.querySelector('[data-agent-spinner]')).toBeNull()

    const quietBotCollapsed = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-desc-worker"] > [data-thread-collapsed-pill]'
    )!
    expect(quietBotCollapsed.getAttribute('data-thread-collapsed-active')).toBeNull()
    expect(quietBotCollapsed.getAttribute('aria-label')).toBe('Expand Test Runner thread')
    expect(quietBotCollapsed.querySelector('[data-agent-spinner]')).toBeNull()
  })
})
