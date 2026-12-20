// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type {
  AgentSessionSubscribeEvent,
  AgentSessionTurnActivity
} from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { createStructuredAgentSessionMessageProjection } from '../../../../shared/agent-session/view/structured-agent-session-message-stream'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { selectStructuredAgentTurnActivity } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-activity'
import { NativeChatMessageList } from './NativeChatMessageList'
import type { NativeChatLiveSession } from './session/terminal/read/native-chat-live-session-contract'

// The window is active: these checks cover retry lines, not the New divider's away state.
vi.mock('@/lib/window-activity/use-window-active', () => ({
  useWindowActive: (enabled: boolean) => enabled
}))

const BASE_TIME = 1_700_000_000_000
const TURN_ID = 'turn-1'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function message(id: string, role: NativeChatMessage['role'], text: string): NativeChatMessage {
  return {
    id,
    role,
    source: 'transcript',
    timestamp: BASE_TIME,
    blocks: [{ type: 'text', text }]
  }
}

function wireActivity(
  activity: AgentSessionTurnActivity | null,
  receivedAt: number
): ReturnType<typeof selectStructuredAgentTurnActivity> {
  const snapshot: AgentSessionSubscribeEvent = {
    type: 'snapshot',
    sessionId: 's1',
    fence: 1,
    hostNow: receivedAt,
    activity,
    page: {
      sessionId: 's1',
      epoch: 'e1',
      direction: 'tail',
      items: [],
      removedItemIds: [],
      submissions: [],
      window: { oldest: null, newest: null, nextCursor: { epoch: 'e1', sequence: 1 } },
      liveCursor: { epoch: 'e1', sequence: 1 },
      hasOlder: false,
      hasNewer: false,
      hostNow: receivedAt
    }
  }
  const state = reduceStructuredAgentSession(
    EMPTY_STRUCTURED_AGENT_SESSION,
    { type: 'event', event: snapshot },
    receivedAt
  )
  return selectStructuredAgentTurnActivity(state.items, TURN_ID, state.activity, state.hostClock)
}

function renderList(
  agent: AgentType,
  messages: NativeChatMessage[],
  turnActivity: ReturnType<typeof selectStructuredAgentTurnActivity>
): React.JSX.Element {
  const session: NativeChatLiveSession = {
    messages,
    agent,
    sessionId: 's1',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied'
  }
  return (
    <TooltipProvider delayDuration={0}>
      <NativeChatMessageList
        session={session}
        isWorking
        expandSignal={false}
        turnActivity={turnActivity}
      />
    </TooltipProvider>
  )
}

function activityElement(): HTMLElement | null {
  return document.querySelector('[data-native-chat-turn-activity]')
}

const prompt = message('ask-1', 'user', 'Add jitter to the webhook retry backoff.')

describe('NativeChatMessageList provider retry activity line', () => {
  it('counts down rate-limit retries live, drops timer at 0, shows tooltip, and clears on next event', () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)

    const retryActivity: AgentSessionTurnActivity = {
      turnId: TURN_ID,
      text: 'Rate limited · retrying (1/10)',
      retry: {
        kind: 'rate_limited',
        attempt: 1,
        maxAttempts: 10,
        retryAt: BASE_TIME + 12_000,
        rawMessage: '429 Too Many Requests'
      }
    }
    const view = render(renderList('claude', [prompt], wireActivity(retryActivity, BASE_TIME)))

    const line = activityElement()
    expect(line?.textContent).toBe('Rate limited · retrying in 12s (1/10)')
    // Spinner stays neutral (no warning/amber styling anywhere on the line).
    expect(line?.innerHTML).not.toMatch(/warning|amber|yellow/i)

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
      const trigger = line?.querySelector<HTMLElement>('[data-slot="tooltip-trigger"]')
      expect(trigger).not.toBeNull()
      trigger?.focus()
    })
    expect(screen.getByRole('tooltip').textContent).toBe('429 Too Many Requests')

    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(activityElement()?.textContent).toBe('Rate limited · retrying in 11s (1/10)')

    act(() => {
      vi.advanceTimersByTime(11_000)
    })
    expect(activityElement()?.textContent).toBe('Rate limited · retrying (1/10)')
    // Once countdown hits 0, no retry countdown timer keeps polling.
    expect(vi.getTimerCount()).toBe(0)

    view.rerender(
      renderList(
        'claude',
        [prompt, message('reply-1', 'assistant', 'Added full jitter to computeRetryDelay.')],
        wireActivity(null, BASE_TIME + 12_500)
      )
    )
    expect(activityElement()?.textContent).toBe('Working…')
    expect(screen.queryByText(/recovered|reconnected/i)).toBeNull()
  })

  it('renders 429 without delay, 5xx, and attemptless retries with tooltip and clears on next activity', () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)

    const view = render(renderList('codex', [prompt], null))
    expect(activityElement()?.textContent).toBe('Waiting for Codex…')
    const baselineTimers = vi.getTimerCount()

    view.rerender(
      renderList(
        'codex',
        [prompt],
        wireActivity(
          {
            turnId: TURN_ID,
            text: 'Rate limited · retrying (2/5)',
            retry: {
              kind: 'rate_limited',
              attempt: 2,
              maxAttempts: 5,
              rawMessage: '429 Too Many Requests'
            }
          },
          BASE_TIME
        )
      )
    )
    expect(activityElement()?.textContent).toBe('Rate limited · retrying (2/5)')
    // No delay means no countdown timer is scheduled.
    expect(vi.getTimerCount()).toBe(baselineTimers)

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
      activityElement()?.querySelector<HTMLElement>('[data-slot="tooltip-trigger"]')?.focus()
    })
    expect(screen.getByRole('tooltip').textContent).toBe('429 Too Many Requests')

    view.rerender(
      renderList(
        'codex',
        [prompt],
        wireActivity(
          {
            turnId: TURN_ID,
            text: 'Server busy · retrying (2/5)',
            retry: {
              kind: 'server_error',
              attempt: 2,
              maxAttempts: 5,
              rawMessage: '503 Service Unavailable'
            }
          },
          BASE_TIME + 1_000
        )
      )
    )
    expect(activityElement()?.textContent).toBe('Server busy · retrying (2/5)')

    view.rerender(
      renderList(
        'codex',
        [prompt],
        wireActivity(
          {
            turnId: TURN_ID,
            text: 'Server busy · retrying',
            retry: {
              kind: 'server_error',
              rawMessage: 'stream disconnected before completion'
            }
          },
          BASE_TIME + 2_000
        )
      )
    )
    expect(activityElement()?.textContent).toBe('Server busy · retrying')

    view.rerender(
      renderList(
        'codex',
        [prompt],
        wireActivity({ turnId: TURN_ID, text: 'Drafting a response' }, BASE_TIME + 3_000)
      )
    )
    expect(activityElement()?.textContent).toBe('Drafting a response')
  })

  it('renders an agent_busy waiting status row with countdown and tooltip, then clears when accepted', () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)

    const busyActivity: AgentSessionTurnActivity = {
      turnId: TURN_ID,
      text: 'Waiting for current turn · retrying',
      retry: {
        kind: 'agent_busy',
        retryAt: BASE_TIME + 4_000,
        rawMessage: 'Invalid request: another turn is already in progress'
      }
    }
    const view = render(renderList('kimi', [prompt], wireActivity(busyActivity, BASE_TIME)))

    const line = activityElement()
    expect(line?.textContent).toBe('Waiting for current turn · retrying in 4s')

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
      line?.querySelector<HTMLElement>('[data-slot="tooltip-trigger"]')?.focus()
    })
    expect(screen.getByRole('tooltip').textContent).toBe(
      'Invalid request: another turn is already in progress'
    )

    act(() => {
      vi.advanceTimersByTime(4_000)
    })
    expect(activityElement()?.textContent).toBe('Waiting for current turn · retrying')
    expect(vi.getTimerCount()).toBe(0)

    view.rerender(
      renderList(
        'kimi',
        [prompt, message('reply-1', 'assistant', 'Done.')],
        wireActivity(null, BASE_TIME + 4_500)
      )
    )
    expect(activityElement()?.textContent).toBe('Working…')
  })

  it('hides root retry rows stamped with liveRetryShown even after reopen, keeping older-host retry rows and terminal failure notices', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 800, 600)
    )
    const project = createStructuredAgentSessionMessageProjection()
    const makeItems = (liveRetryShown: boolean): AgentJournalRenderItem[] => [
      {
        itemId: 'user-1',
        sequence: 1,
        revision: 1,
        observedAt: BASE_TIME,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Update retry jitter.' }]
        }
      },
      {
        itemId: 'turn-item-1',
        sequence: 2,
        revision: 1,
        observedAt: BASE_TIME + 100,
        body: {
          kind: 'status',
          text: '',
          turnLifecycle: { turnId: TURN_ID, state: 'completed', startedAt: BASE_TIME + 100 }
        }
      },
      {
        itemId: 'retry-root',
        sequence: 3,
        revision: 1,
        observedAt: BASE_TIME + 500,
        turnScope: { kind: 'turn', turnItemId: 'turn-item-1' },
        body: {
          kind: 'status',
          tone: 'warning',
          ...(liveRetryShown ? { liveRetryShown: true as const } : {}),
          ...agentSessionFailureWords(
            agentSessionFailureFact('providerRetrying', {
              retry: { error: 'rate_limit', status: 429, attempt: 1, maxRetries: 10 }
            }),
            { agentName: 'Claude', surface: 'row' }
          )
        }
      },
      {
        itemId: 'terminal-failure',
        sequence: 4,
        revision: 1,
        observedAt: BASE_TIME + 2_000,
        turnScope: { kind: 'turn', turnItemId: 'turn-item-1' },
        body: {
          kind: 'status',
          tone: 'error',
          ...agentSessionFailureWords(agentSessionFailureFact('providerUnavailable'), {
            provider: 'codex',
            agentName: 'Codex',
            surface: 'row'
          })
        }
      }
    ]

    // Older host / old saved chat (no liveRetryShown): keeps the warning retry notice row rendered.
    const olderHostState = reduceStructuredAgentSession(
      EMPTY_STRUCTURED_AGENT_SESSION,
      {
        type: 'event',
        event: {
          type: 'snapshot',
          sessionId: 's-older',
          fence: 1,
          activity: null,
          page: {
            sessionId: 's-older',
            epoch: 'e1',
            direction: 'tail',
            items: makeItems(false),
            removedItemIds: [],
            submissions: [],
            window: { oldest: null, newest: null, nextCursor: { epoch: 'e1', sequence: 4 } },
            liveCursor: { epoch: 'e1', sequence: 4 },
            hasOlder: false,
            hasNewer: false
          }
        }
      },
      BASE_TIME + 5_000
    )
    const view = render(renderList('codex', project(olderHostState.items, [], []), null))
    expect(screen.getByText(/Claude is rate-limited and retrying/i)).toBeTruthy()
    expect(screen.getByText(/Codex couldn't respond because the service is busy/i)).toBeTruthy()

    // Current host reopened after recovery (fresh state, activity: null): hides stamped root retry row, keeps terminal failure.
    const reopenedState = reduceStructuredAgentSession(
      EMPTY_STRUCTURED_AGENT_SESSION,
      {
        type: 'event',
        event: {
          type: 'snapshot',
          sessionId: 's-reopen',
          fence: 2,
          activity: null,
          page: {
            sessionId: 's-reopen',
            epoch: 'e2',
            direction: 'tail',
            items: makeItems(true),
            removedItemIds: [],
            submissions: [],
            window: { oldest: null, newest: null, nextCursor: { epoch: 'e2', sequence: 4 } },
            liveCursor: { epoch: 'e2', sequence: 4 },
            hasOlder: false,
            hasNewer: false
          }
        }
      },
      BASE_TIME + 10_000
    )
    view.rerender(renderList('codex', project(reopenedState.items, [], []), null))
    expect(screen.queryByText(/Claude is rate-limited and retrying/i)).toBeNull()
    expect(screen.getByText(/Codex couldn't respond because the service is busy/i)).toBeTruthy()
  })
})
