// @vitest-environment happy-dom
import { createRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { disposeOrchestrationSessionWorkers } from '@/lib/orchestration-session-workers'
import {
  botGroupOwnerMessageBlocks,
  buildBotGroupThreadForest,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type {
  OrchestrationSessionWorker,
  OrchestrationSessionWorkersResult
} from '../../../../shared/orchestration-session-workers'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupThreadTree } from './BotGroupThreadTree'
import { useBotGroupTurnWorkers } from './use-bot-group-turn-workers'

const callRuntimeRpcMock =
  vi.fn<(...args: unknown[]) => Promise<OrchestrationSessionWorkersResult>>()

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

const FIXED_NOW = Date.parse('2026-12-11T16:00:00Z')
const LOCAL_TARGET = { kind: 'local' } as const

function makeGroup(sessionId: string): BotGroup {
  return {
    id: 'group-retry',
    hostId: 'local',
    name: 'Retry Group',
    revision: 1,
    folder: 'retry-group',
    folderWorkspaceId: 'ws-retry',
    createdAt: FIXED_NOW - 120_000,
    members: [
      {
        botId: 'bot-release',
        sessionId
      }
    ],
    formerSessionIds: [],
    replyMode: { kind: 'mentions' }
  }
}

function makeMessages(
  sessionId: string,
  dispatchIds: string[],
  extraTurn?: BotGroupTurn
): BotGroupMessage[] {
  const turns: BotGroupTurn[] = [
    {
      operationId: 'op-wait-retry',
      botId: 'bot-release',
      botName: 'Release Bot',
      avatar: null,
      agent: 'codex',
      sessionId,
      reply: 'Started the release worker.',
      outcome: 'success',
      durationMs: 3_000,
      workerDispatchIds: dispatchIds
    }
  ]
  if (extraTurn) {
    turns.push(extraTurn)
  }
  return [
    {
      id: 'root-retry',
      sequence: 1,
      groupId: 'group-retry',
      createdAt: FIXED_NOW - 60_000,
      text: 'Run release verification',
      author: { kind: 'owner' },
      turns
    }
  ]
}

function makeRunningWorker(dispatchId: string, title: string): OrchestrationSessionWorker {
  return {
    dispatchId,
    taskId: `task-${dispatchId}`,
    runId: 'run-retry',
    title,
    agent: 'codex',
    state: 'working',
    activity: 'working',
    liveness: 'live',
    host: 'local',
    worktreeId: null,
    paneKey: null,
    chatSessionId: null,
    startedAt: FIXED_NOW - 20_000,
    settledAt: null
  }
}

function buildOwnerRows(
  messages: readonly BotGroupMessage[]
): ReadonlyMap<string, NativeChatMessage> {
  return new Map(
    messages.map((message) => [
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

function LiveTurnWorkersTree({
  group,
  messages,
  visible
}: {
  group: BotGroup
  messages: BotGroupMessage[]
  visible: boolean
}): React.JSX.Element {
  const workersByDispatchId = useBotGroupTurnWorkers(group, messages, undefined, visible)
  return (
    <TooltipProvider delayDuration={0}>
      <BotGroupThreadTree
        forest={buildBotGroupThreadForest(messages, [], { maxVisualDepth: 3 })}
        hostId="local"
        groupId={group.id}
        tabId="tab-retry"
        isVisible={visible}
        sessions={new Map()}
        workersByDispatchId={workersByDispatchId}
        fileContexts={new Map()}
        roomContext={null}
        roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
        roomRows={new BotGroupTranscriptRows()}
        ownerRows={buildOwnerRows(messages)}
        collapsedIds={new Set()}
        onToggleCollapse={() => {}}
        onStop={() => {}}
        onReplyToMessage={() => {}}
        onReplyToBot={() => {}}
        scrollMessageToTop={() => {}}
      />
    </TooltipProvider>
  )
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

describe('useBotGroupTurnWorkers failed read retry recovery', () => {
  const usedSessions: string[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
    callRuntimeRpcMock.mockReset()
  })

  afterEach(() => {
    cleanup()
    for (const sessionId of usedSessions.splice(0)) {
      disposeOrchestrationSessionWorkers(LOCAL_TARGET, sessionId)
    }
    vi.useRealTimers()
  })

  it('recovers avatar spinner and worker waiting badge automatically after initial and queued reads fail', async () => {
    const sessionId = 'session-retry-recover'
    usedSessions.push(sessionId)
    const worker = makeRunningWorker('disp-retry-1', 'Build signed bundle')

    callRuntimeRpcMock
      .mockRejectedValueOnce(new Error('transient initial read error'))
      .mockRejectedValueOnce(new Error('transient queued reread error'))
      .mockResolvedValue({
        workers: [worker]
      })

    const view = render(
      <LiveTurnWorkersTree
        group={makeGroup(sessionId)}
        messages={makeMessages(sessionId, ['disp-retry-1'])}
        visible
      />
    )

    await act(async () => {
      await flushMicrotasks()
    })

    // Both initial read and queued reread failed: no spinner/waiting badge yet.
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)
    const turnNode = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-wait-retry"]'
    )!
    expect(turnNode.querySelector('[data-bot-avatar-badge="working"]')).toBeNull()
    expect(turnNode.querySelector('[data-turn-waiting-workers]')).toBeNull()

    // Advance time for the bounded retry without any manual visibility toggle or worker notice.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })

    expect(callRuntimeRpcMock.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(turnNode.querySelector('[data-bot-avatar-badge="working"]')).not.toBeNull()
    expect(turnNode.querySelector('[data-agent-spinner]')).not.toBeNull()
    const waitingBadge = turnNode.querySelector<HTMLElement>('[data-turn-waiting-workers="1"]')
    expect(waitingBadge).not.toBeNull()
    expect(waitingBadge?.textContent).toBe('Waiting for worker…')
  })

  it('stops retrying after the bounded attempt limit and allows recovery once a later trigger runs', async () => {
    const sessionId = 'session-retry-bounded'
    usedSessions.push(sessionId)
    callRuntimeRpcMock.mockRejectedValue(new Error('host offline'))

    const group = makeGroup(sessionId)
    const messages = makeMessages(sessionId, ['disp-bound-1'])
    const view = render(<LiveTurnWorkersTree group={group} messages={messages} visible />)

    await act(async () => {
      await flushMicrotasks()
    })
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)

    // Advance well past the full retry backoff window (60s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })

    // Initial read + queued reread + bounded retries only (must retry at least once and stop within a small finite bound).
    const callsAfterBackoffWindow = callRuntimeRpcMock.mock.calls.length
    expect(callsAfterBackoffWindow).toBeGreaterThan(2)
    expect(callsAfterBackoffWindow).toBeLessThanOrEqual(6)

    // Advancing another 60s schedules no further retries.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(callsAfterBackoffWindow)

    // Because the failed dispatch was not treated as permanently resolved, a later update recovers it.
    const worker = makeRunningWorker('disp-bound-1', 'Recovered release worker')
    callRuntimeRpcMock.mockResolvedValue({
      workers: [worker]
    })

    view.rerender(
      <LiveTurnWorkersTree
        group={group}
        messages={makeMessages(sessionId, ['disp-bound-1', 'disp-bound-2'])}
        visible
      />
    )

    await act(async () => {
      await flushMicrotasks()
    })

    const turnNode = view.container.querySelector<HTMLElement>(
      '[data-thread-node-id="turn:op-wait-retry"]'
    )!
    expect(turnNode.querySelector('[data-bot-avatar-badge="working"]')).not.toBeNull()
    expect(turnNode.querySelector('[data-turn-waiting-workers="1"]')?.textContent).toBe(
      'Waiting for worker…'
    )
  })
})
