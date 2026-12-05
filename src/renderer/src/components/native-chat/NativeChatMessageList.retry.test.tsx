// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  claudeProviderFrameActivity,
  createCodexProviderActivityReader,
  type ProviderFrameActivityUpdate
} from '../../../../main/native-chat/agent-session-wire/providers/provider-frame-activity'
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

function wireActivityFromUpdate(
  update: ProviderFrameActivityUpdate,
  receivedAt: number
): ReturnType<typeof selectStructuredAgentTurnActivity> {
  const activity: AgentSessionTurnActivity | null = update
    ? {
        turnId: TURN_ID,
        text: update.text,
        ...(update.retry ? { retry: update.retry } : {})
      }
    : null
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
  it('counts down Claude rate-limit retries live, drops timer at 0, shows tooltip, and clears on next event', () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)

    const retryUpdate = claudeProviderFrameActivity(
      'message:system:api_retry',
      {
        type: 'system',
        subtype: 'api_retry',
        attempt: 1,
        max_retries: 10,
        retry_delay_ms: 12_000,
        error_status: 429,
        error: 'rate_limit'
      },
      BASE_TIME
    )
    const view = render(
      renderList('claude', [prompt], wireActivityFromUpdate(retryUpdate, BASE_TIME))
    )

    const line = activityElement()
    expect(line?.textContent).toBe('Rate limited · retrying in 12s (1/10)')
    // Spinner stays neutral (no warning/amber styling anywhere on the line).
    expect(line?.innerHTML).not.toMatch(/warning|amber|yellow/i)

    // Focus the tooltip trigger (keyboard modality via Tab) to verify the raw provider tooltip.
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

    // Next non-retry event clears the retry line back to normal with no leftover recovered row.
    const clearedUpdate = claudeProviderFrameActivity(
      'message:stream_event:message_start',
      { type: 'stream_event', event: { type: 'message_start' } },
      BASE_TIME + 12_500
    )
    view.rerender(
      renderList(
        'claude',
        [prompt, message('reply-1', 'assistant', 'Added full jitter to computeRetryDelay.')],
        wireActivityFromUpdate(clearedUpdate, BASE_TIME + 12_500)
      )
    )
    expect(activityElement()?.textContent).toBe('Working…')
    expect(screen.queryByText(/recovered|reconnected/i)).toBeNull()
  })

  it('renders Codex 429, 5xx, and attemptless retries with tooltip and clears on next item', () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)

    const readCodex = createCodexProviderActivityReader()
    const view = render(renderList('codex', [prompt], null))
    expect(activityElement()?.textContent).toBe('Waiting for Codex…')
    const baselineTimers = vi.getTimerCount()

    const rateLimitUpdate = readCodex(
      'error',
      {
        error: {
          message: 'Reconnecting... 2/5',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
          additionalDetails: '429 Too Many Requests'
        },
        willRetry: true
      },
      BASE_TIME
    )
    view.rerender(renderList('codex', [prompt], wireActivityFromUpdate(rateLimitUpdate, BASE_TIME)))
    expect(activityElement()?.textContent).toBe('Rate limited · retrying (2/5)')
    // No delay means no countdown timer is scheduled.
    expect(vi.getTimerCount()).toBe(baselineTimers)

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
      activityElement()?.querySelector<HTMLElement>('[data-slot="tooltip-trigger"]')?.focus()
    })
    expect(screen.getByRole('tooltip').textContent).toBe('429 Too Many Requests')

    const serverErrorUpdate = readCodex(
      'error',
      {
        error: {
          message: 'Reconnecting... 2/5',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } },
          additionalDetails: '503 Service Unavailable'
        },
        willRetry: true
      },
      BASE_TIME + 1_000
    )
    view.rerender(
      renderList('codex', [prompt], wireActivityFromUpdate(serverErrorUpdate, BASE_TIME + 1_000))
    )
    expect(activityElement()?.textContent).toBe('Server busy · retrying (2/5)')

    const noAttemptUpdate = readCodex(
      'error',
      {
        error: {
          message: 'Reconnecting... waiting for network',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } },
          additionalDetails: 'stream disconnected before completion'
        },
        willRetry: true
      },
      BASE_TIME + 2_000
    )
    view.rerender(
      renderList('codex', [prompt], wireActivityFromUpdate(noAttemptUpdate, BASE_TIME + 2_000))
    )
    expect(activityElement()?.textContent).toBe('Server busy · retrying')

    const nextEventUpdate = readCodex(
      'item/started',
      { item: { type: 'agentMessage' } },
      BASE_TIME + 3_000
    )
    view.rerender(
      renderList('codex', [prompt], wireActivityFromUpdate(nextEventUpdate, BASE_TIME + 3_000))
    )
    expect(activityElement()?.textContent).toBe('Drafting a response')
  })

  it('omits persisted providerRetrying journal rows while keeping terminal failure notices rendered', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 800, 600)
    )
    const project = createStructuredAgentSessionMessageProjection()
    const items: AgentJournalRenderItem[] = [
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
        itemId: 'retry-claude',
        sequence: 2,
        revision: 1,
        observedAt: BASE_TIME + 500,
        body: {
          kind: 'status',
          tone: 'warning',
          ...agentSessionFailureWords(
            agentSessionFailureFact('providerRetrying', {
              retry: { error: 'rate_limit', status: 429, attempt: 1, maxRetries: 10 }
            }),
            { agentName: 'Claude', surface: 'row' }
          )
        }
      },
      {
        itemId: 'retry-codex',
        sequence: 3,
        revision: 1,
        observedAt: BASE_TIME + 1_000,
        body: {
          kind: 'status',
          tone: 'warning',
          ...agentSessionFailureWords(
            agentSessionFailureFact('providerRetrying', {
              retry: { status: 429, cause: '429 Too Many Requests' }
            }),
            { agentName: 'Codex', surface: 'row' }
          )
        }
      },
      {
        itemId: 'terminal-failure',
        sequence: 4,
        revision: 1,
        observedAt: BASE_TIME + 2_000,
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
    const projected = project(items, [], [])
    expect(projected.map((item) => item.id)).toEqual(['user-1', 'terminal-failure'])
    render(renderList('codex', projected, null))

    expect(screen.queryByText(/rate-limited and retrying|retrying: Reconnecting/i)).toBeNull()
    expect(screen.getByText(/Codex couldn't respond because the service is busy/i)).toBeTruthy()
  })
})
