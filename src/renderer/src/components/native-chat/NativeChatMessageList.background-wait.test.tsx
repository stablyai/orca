// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type {
  AgentSessionSubscribeEvent,
  AgentSessionTurnActivity
} from '#shared/agent-session/agent-session-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { selectStructuredAgentTurnActivity } from '#shared/native-chat/transcript/turns/native-chat-turn-activity'
import { NativeChatMessageList } from './NativeChatMessageList'
import type { NativeChatLiveSession } from './session/terminal/read/native-chat-live-session-contract'

vi.mock('@/lib/window-activity/use-window-active', () => ({
  useWindowActive: (enabled: boolean) => enabled
}))

const BASE_TIME = 1_700_000_000_000
const TURN_ID = 'turn-1'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function wireActivity(activity: AgentSessionTurnActivity | null) {
  const snapshot: AgentSessionSubscribeEvent = {
    type: 'snapshot',
    sessionId: 's1',
    fence: 1,
    hostNow: BASE_TIME,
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
      hostNow: BASE_TIME
    }
  }
  const state = reduceStructuredAgentSession(
    EMPTY_STRUCTURED_AGENT_SESSION,
    { type: 'event', event: snapshot },
    BASE_TIME
  )
  return selectStructuredAgentTurnActivity(state.items, TURN_ID, state.activity, state.hostClock)
}

function renderList(
  turnActivity: ReturnType<typeof selectStructuredAgentTurnActivity>,
  stopping = false
) {
  const messages: NativeChatMessage[] = [
    {
      id: 'ask-1',
      role: 'user',
      source: 'transcript',
      timestamp: BASE_TIME,
      blocks: [{ type: 'text', text: 'Run teamwork on this refactor.' }]
    },
    {
      id: 'reply-1',
      role: 'assistant',
      source: 'transcript',
      timestamp: BASE_TIME + 1_000,
      blocks: [{ type: 'text', text: 'Dispatched background workers.' }]
    }
  ]
  const session: NativeChatLiveSession = {
    messages,
    agent: 'antigravity',
    sessionId: 's1',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied'
  }
  return render(
    <TooltipProvider delayDuration={0}>
      <NativeChatMessageList
        session={session}
        isWorking
        stopping={stopping}
        expandSignal={false}
        turnActivity={turnActivity}
      />
    </TooltipProvider>
  )
}

describe('NativeChatMessageList passive background-wait activity line', () => {
  it('renders localized subagent and command wait labels with a static clock instead of a spinner', () => {
    const view = renderList(
      wireActivity({
        turnId: TURN_ID,
        text: 'Waiting on 2 subagents and 1 command',
        backgroundWait: { backgroundTasks: 1, subagents: 2, commandsOnly: true }
      })
    )

    const line = document.querySelector('[data-native-chat-turn-activity]')
    expect(line?.textContent).toBe('Waiting on 2 subagents and 1 command')
    expect(line?.querySelector('.lucide-clock')).not.toBeNull()
    expect(line?.querySelector('.lucide-brain')).toBeNull()
    expect(line?.querySelector('[aria-hidden="true"]')?.textContent).not.toBe(
      'Waiting on 2 subagents and 1 command'
    )

    // Stays visible beneath an open reply row (`state: 'running'`) instead of yielding.
    view.rerender(
      <TooltipProvider delayDuration={0}>
        <NativeChatMessageList
          session={{
            messages: [
              {
                id: 'ask-1',
                role: 'user',
                source: 'transcript',
                timestamp: BASE_TIME,
                blocks: [{ type: 'text', text: 'Run teamwork on this refactor.' }]
              },
              {
                id: 'reply-1',
                role: 'assistant',
                source: 'transcript',
                journalRevision: 1,
                state: 'running',
                timestamp: BASE_TIME + 1_000,
                blocks: [{ type: 'text', text: 'Dispatched background workers.' }]
              }
            ],
            agent: 'antigravity',
            sessionId: 's1',
            status: 'ready',
            readPhase: 'ready',
            hasMore: false,
            loadingEarlier: false,
            olderHistoryGeneration: 0,
            loadEarlier: async () => 'applied'
          }}
          isWorking
          expandSignal={false}
          turnActivity={wireActivity({
            turnId: TURN_ID,
            text: 'Waiting on 2 subagents and 1 command',
            backgroundWait: { backgroundTasks: 1, subagents: 2, commandsOnly: true }
          })}
        />
      </TooltipProvider>
    )
    expect(document.querySelector('[data-native-chat-turn-activity]')?.textContent).toBe(
      'Waiting on 2 subagents and 1 command'
    )

    view.rerender(
      <TooltipProvider delayDuration={0}>
        <NativeChatMessageList
          session={{
            messages: [
              {
                id: 'ask-1',
                role: 'user',
                source: 'transcript',
                timestamp: BASE_TIME,
                blocks: [{ type: 'text', text: 'Run teamwork on this refactor.' }]
              },
              {
                id: 'reply-1',
                role: 'assistant',
                source: 'transcript',
                timestamp: BASE_TIME + 1_000,
                blocks: [{ type: 'text', text: 'Dispatched background workers.' }]
              }
            ],
            agent: 'antigravity',
            sessionId: 's1',
            status: 'ready',
            readPhase: 'ready',
            hasMore: false,
            loadingEarlier: false,
            olderHistoryGeneration: 0,
            loadEarlier: async () => 'applied'
          }}
          isWorking
          stopping
          expandSignal={false}
          turnActivity={wireActivity({
            turnId: TURN_ID,
            text: 'Waiting on 2 subagents and 1 command',
            backgroundWait: { backgroundTasks: 1, subagents: 2, commandsOnly: true }
          })}
        />
      </TooltipProvider>
    )
    const stoppingLine = document.querySelector('[data-native-chat-turn-activity]')
    expect(stoppingLine?.textContent).toContain('Stopping…')
    expect(stoppingLine?.querySelector('.lucide-clock')).toBeNull()
  })
})
