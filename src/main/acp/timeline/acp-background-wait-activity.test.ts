import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionTurnActivity } from '#shared/agent-session/agent-session-wire'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { ANTIGRAVITY_CHILD_UPDATE_METHOD } from '../acp-dialects/antigravity-child-sessions'
import { AcpAgentTurnQuiet } from '../journal/acp-agent-turn-quiet'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { AcpSessionLaneSlot } from '../session/acp-session-lane-slot'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const SESSION_ID = 'root-session-1'

function sessionUpdate(update: Record<string, unknown>) {
  return { sessionId: SESSION_ID, update }
}

function createRetrySlotHarness(generation: string, now: number) {
  const activities: (AgentSessionTurnActivity | null)[] = []
  const setActivity = (activity: AgentSessionTurnActivity | null): void => {
    activities.push(activity)
  }
  let refuseWrites = false
  const lane = new AcpStructuredLane({
    sink: {
      tryAppendTransition: () =>
        refuseWrites ? { accepted: false, reason: 'backpressure' } : { accepted: true },
      setActivity
    },
    sessionId: SESSION_ID,
    agent: 'antigravity',
    agentName: 'Antigravity',
    generation,
    providerSessionId: SESSION_ID,
    dialect: ANTIGRAVITY_ACP_DIALECT,
    logger: { warn: () => {}, error: () => {} },
    onInputAccepted: () => {},
    onFailed: () => {},
    now: () => now
  })
  const captured: {
    publishRetry?: (activity: Omit<AgentSessionTurnActivity, 'turnId'> | null) => void
  } = {}
  const slot = new AcpSessionLaneSlot()
  slot.open({
    setActivity,
    launch: {
      args: [],
      env: {},
      sessionStoreArgs: [],
      spec: {
        observeTurnRetries: ({ publish }) => {
          captured.publishRetry = publish
          return {
            progress: () => publish(null),
            dispose: () => {}
          }
        }
      }
    },
    lane,
    providerSessionId: SESSION_ID,
    attaching: false,
    onReplayOverflow: () => {},
    now: () => now
  })
  return {
    activities,
    lane,
    slot,
    captured,
    setRefuseWrites: (value: boolean) => {
      refuseWrites = value
    }
  }
}

describe('AcpBackgroundWaitActivity', () => {
  it('emits, updates, and clears passive background-wait activity for Antigravity background tasks and subagents', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION_ID,
      dialect: ANTIGRAVITY_ACP_DIALECT
    })

    translator.openPrompt('msg-1', 100)

    // Foreground execute call starts, then model reply hands it off to background.
    translator.notification(
      'session/update',
      sessionUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'cmd-1',
        name: 'run_command',
        title: 'npm test',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { CommandLine: 'npm test' }
      }),
      110
    )
    translator.notification(
      'session/update',
      sessionUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Running tests in the background.' }
      }),
      120
    )

    // Model step ends -> passive background-wait activity appears for 1 command.
    const onUsage = translator.notification(
      'session/update',
      sessionUpdate({
        sessionUpdate: 'usage_update',
        size: 100_000,
        used: 2_000
      }),
      130
    )
    expect(onUsage).toContainEqual({
      type: 'activity',
      text: 'Waiting on 1 command',
      backgroundWait: { backgroundTasks: 1, subagents: 0, commandsOnly: true },
      passive: true
    })

    // A working subagent is discovered after usage_update -> combined count updates.
    const onSubagentWorking = translator.notification(
      ANTIGRAVITY_CHILD_UPDATE_METHOD,
      {
        type: 'status',
        rootSessionId: SESSION_ID,
        childSessionId: 'sub-1',
        label: 'Teamwork',
        state: 'working',
        started: true
      },
      140
    )
    expect(onSubagentWorking).toContainEqual({
      type: 'activity',
      text: 'Waiting on 1 subagent and 1 command',
      backgroundWait: { backgroundTasks: 1, subagents: 1, commandsOnly: true },
      passive: true
    })

    // An idle Swarm member does NOT increase the waiting subagent count.
    const onSwarmIdle = translator.notification(
      ANTIGRAVITY_CHILD_UPDATE_METHOD,
      {
        type: 'status',
        rootSessionId: SESSION_ID,
        childSessionId: 'swarm-idle-1',
        label: 'Helper',
        state: 'idle',
        started: true
      },
      145
    )
    expect(onSwarmIdle.some((event) => event.type === 'activity')).toBe(false)

    // Background command finishes -> wait drops to subagent only.
    const onCmdDone = translator.notification(
      'session/update',
      sessionUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'cmd-1',
        status: 'completed'
      }),
      150
    )
    expect(onCmdDone).toContainEqual({
      type: 'activity',
      text: 'Waiting on 1 subagent',
      backgroundWait: { backgroundTasks: 0, subagents: 1 },
      passive: true
    })

    // Subagent completes -> passive wait clears immediately.
    const onSubagentDone = translator.notification(
      ANTIGRAVITY_CHILD_UPDATE_METHOD,
      {
        type: 'status',
        rootSessionId: SESSION_ID,
        childSessionId: 'sub-1',
        label: 'Teamwork',
        state: 'completed'
      },
      160
    )
    expect(onSubagentDone).toContainEqual({
      type: 'activity',
      text: null,
      passive: true
    })
  })

  it('clears background-wait immediately when a new model step begins and skips while foreground tools run', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION_ID,
      dialect: ANTIGRAVITY_ACP_DIALECT
    })

    translator.openPrompt('msg-2', 200)
    translator.notification(
      ANTIGRAVITY_CHILD_UPDATE_METHOD,
      {
        type: 'status',
        rootSessionId: SESSION_ID,
        childSessionId: 'sub-2',
        label: 'Researcher',
        state: 'working',
        started: true
      },
      210
    )
    // While a foreground read tool is still running, usage_update does not claim passive wait.
    translator.notification(
      'session/update',
      sessionUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'read-1',
        name: 'read_file',
        title: 'Read file',
        kind: 'read',
        status: 'in_progress'
      }),
      220
    )
    const duringForegroundTool = translator.notification(
      'session/update',
      sessionUpdate({ sessionUpdate: 'usage_update', size: 100_000, used: 1_000 }),
      230
    )
    expect(duringForegroundTool.some((event) => event.type === 'activity')).toBe(false)

    // Once foreground tool ends and the model step finishes, wait appears.
    translator.notification(
      'session/update',
      sessionUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'read-1',
        status: 'completed'
      }),
      240
    )
    const afterStep = translator.notification(
      'session/update',
      sessionUpdate({ sessionUpdate: 'usage_update', size: 100_000, used: 1_500 }),
      250
    )
    expect(afterStep).toContainEqual({
      type: 'activity',
      text: 'Waiting on 1 subagent',
      backgroundWait: { backgroundTasks: 0, subagents: 1 },
      passive: true
    })

    // A new thought chunk clears the passive wait immediately.
    const onResume = translator.notification(
      'session/update',
      sessionUpdate({
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'Checking subagent reply…' }
      }),
      260
    )
    expect(onResume).toContainEqual({
      type: 'activity',
      text: null,
      passive: true
    })
  })

  it('does not emit background-wait on dialects without usageEndsModelStep', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION_ID,
      dialect: GENERIC_ACP_DIALECT
    })
    translator.openPrompt('msg-3', 300)
    const events = translator.notification(
      'session/update',
      sessionUpdate({ sessionUpdate: 'usage_update', size: 100_000, used: 1_000 }),
      310
    )
    expect(events.some((event) => event.type === 'activity')).toBe(false)
  })

  it('treats passive background-wait activity events as passive for AcpAgentTurnQuiet', () => {
    vi.useFakeTimers()
    try {
      const translator = new AcpTimelineTranslator({
        sessionId: SESSION_ID,
        dialect: ANTIGRAVITY_ACP_DIALECT
      })
      const applied: ProviderTimelineEvent[] = []
      const quiet = new AcpAgentTurnQuiet(
        {
          translator,
          apply: (events) => applied.push(...events)
        },
        () => Date.now()
      )

      // Open an unprompted agent wake turn.
      const wakeEvents = translator.notification(
        'session/update',
        sessionUpdate({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Background update received.' }
        }),
        1_000
      )
      quiet.observe(wakeEvents)

      // Advance 15s (quiet window is 20s), then observe a passive background-wait event.
      vi.advanceTimersByTime(15_000)
      quiet.observe([
        {
          type: 'activity',
          text: 'Waiting on 1 subagent',
          backgroundWait: { backgroundTasks: 0, subagents: 1 },
          passive: true
        }
      ])

      // 6s later (21s total), the quiet timer must fire because passive activity did not reset it.
      vi.advanceTimersByTime(6_000)
      expect(applied.some((event) => event.type === 'turn.end')).toBe(true)
      quiet.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not replace or clear an active retry while background work changes or settles', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION_ID,
      dialect: ANTIGRAVITY_ACP_DIALECT
    })

    translator.openPrompt('msg-4', 400)
    translator.notification(
      'session/update',
      sessionUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Dispatched two workers.' }
      }),
      405
    )
    translator.notification(
      ANTIGRAVITY_CHILD_UPDATE_METHOD,
      {
        type: 'status',
        rootSessionId: SESSION_ID,
        childSessionId: 'sub-a',
        label: 'Worker A',
        state: 'working',
        started: true
      },
      410
    )
    translator.notification(
      ANTIGRAVITY_CHILD_UPDATE_METHOD,
      {
        type: 'status',
        rootSessionId: SESSION_ID,
        childSessionId: 'sub-b',
        label: 'Worker B',
        state: 'working',
        started: true
      },
      415
    )

    const initialWait = translator.notification(
      'session/update',
      sessionUpdate({ sessionUpdate: 'usage_update', size: 100_000, used: 1_000 }),
      420
    )
    expect(initialWait).toContainEqual({
      type: 'activity',
      text: 'Waiting on 2 subagents',
      backgroundWait: { backgroundTasks: 0, subagents: 2 },
      passive: true
    })

    // Retry observer takes ownership of the activity slot.
    translator.setRetryActivityActive(true)

    // Count change from 2 -> 1 must NOT replace the retry activity.
    const onFirstDone = translator.notification(
      ANTIGRAVITY_CHILD_UPDATE_METHOD,
      {
        type: 'status',
        rootSessionId: SESSION_ID,
        childSessionId: 'sub-a',
        label: 'Worker A',
        state: 'completed'
      },
      430
    )
    expect(onFirstDone.some((event) => event.type === 'activity')).toBe(false)

    // When retry clears while sub-b is still working, syncing restores the wait label.
    translator.setRetryActivityActive(false)
    expect(translator.syncBackgroundWait()).toEqual([
      {
        type: 'activity',
        text: 'Waiting on 1 subagent',
        backgroundWait: { backgroundTasks: 0, subagents: 1 },
        passive: true
      }
    ])

    // If retry takes over again and the last child settles, wait must NOT emit activity: null.
    translator.setRetryActivityActive(true)
    const onLastDone = translator.notification(
      ANTIGRAVITY_CHILD_UPDATE_METHOD,
      {
        type: 'status',
        rootSessionId: SESSION_ID,
        childSessionId: 'sub-b',
        label: 'Worker B',
        state: 'completed'
      },
      440
    )
    expect(onLastDone.some((event) => event.type === 'activity')).toBe(false)

    // Once retry clears with no remaining background work, sync emits nothing.
    translator.setRetryActivityActive(false)
    expect(translator.syncBackgroundWait()).toEqual([])
  })

  it('restores remaining background-wait when retry clears after routed tool_call_update progress', async () => {
    const activities: (AgentSessionTurnActivity | null)[] = []
    const setActivity = (activity: AgentSessionTurnActivity | null): void => {
      activities.push(activity)
    }
    const lane = new AcpStructuredLane({
      sink: {
        tryAppendTransition: () => ({ accepted: true }),
        setActivity
      },
      sessionId: SESSION_ID,
      agent: 'antigravity',
      agentName: 'Antigravity',
      generation: 'gen-1',
      providerSessionId: SESSION_ID,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      logger: { warn: () => {}, error: () => {} },
      onInputAccepted: () => {},
      onFailed: () => {},
      now: () => 500
    })

    const captured: {
      publishRetry?: (activity: Omit<AgentSessionTurnActivity, 'turnId'> | null) => void
    } = {}

    const slot = new AcpSessionLaneSlot()
    slot.open({
      setActivity,
      launch: {
        args: [],
        env: {},
        sessionStoreArgs: [],
        spec: {
          observeTurnRetries: ({ publish }) => {
            captured.publishRetry = publish
            return {
              progress: () => publish(null),
              dispose: () => {}
            }
          }
        }
      },
      lane,
      providerSessionId: SESSION_ID,
      attaching: false,
      onReplayOverflow: () => {},
      now: () => 500
    })

    lane.apply(lane.translator.openPrompt('msg-5', 500).events)
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({
          sessionUpdate: 'tool_call',
          toolCallId: 'cmd-5',
          name: 'run_command',
          title: 'npm test',
          kind: 'execute',
          status: 'in_progress',
          rawInput: { CommandLine: 'npm test' }
        }),
        510
      )
    )
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Waiting on command and subagent.' }
        }),
        515
      )
    )
    lane.apply(
      lane.translator.notification(
        ANTIGRAVITY_CHILD_UPDATE_METHOD,
        {
          type: 'status',
          rootSessionId: SESSION_ID,
          childSessionId: 'sub-5',
          label: 'Worker',
          state: 'working',
          started: true
        },
        520
      )
    )
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({ sessionUpdate: 'usage_update', size: 100_000, used: 1_000 }),
        525
      )
    )

    // Let the queued turn-open microtask attach the retry observer.
    await Promise.resolve()
    expect(activities.at(-1)).toEqual({
      turnId: lane.openTurnId,
      text: 'Waiting on 1 subagent and 1 command',
      backgroundWait: { backgroundTasks: 1, subagents: 1, commandsOnly: true }
    })

    // Retry takes ownership of the activity slot.
    captured.publishRetry?.({ text: 'Retrying…' })
    expect(activities.at(-1)?.text).toBe('Retrying…')

    // Routed update order: translator receives tool_call_update BEFORE slot.observeUpdate calls progress().
    const cmdUpdate = sessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd-5',
      status: 'completed'
    })
    lane.apply(lane.translator.notification('session/update', cmdUpdate, 530))
    slot.observeUpdate({
      sessionId: SESSION_ID,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'cmd-5',
        status: 'completed'
      }
    })

    // Retry cleared on progress, and the remaining subagent wait is immediately restored.
    expect(activities.at(-1)).toEqual({
      turnId: lane.openTurnId,
      text: 'Waiting on 1 subagent',
      backgroundWait: { backgroundTasks: 0, subagents: 1 }
    })
    slot.dispose()
  })

  it('drops a backpressured passive wait if a newer retry takes ownership before drain', async () => {
    const { activities, lane, slot, captured, setRefuseWrites } = createRetrySlotHarness(
      'gen-2',
      600
    )

    lane.apply(lane.translator.openPrompt('msg-6', 600).events)
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({
          sessionUpdate: 'tool_call',
          toolCallId: 'cmd-6',
          name: 'run_command',
          title: 'npm test',
          kind: 'execute',
          status: 'in_progress',
          rawInput: { CommandLine: 'npm test' }
        }),
        610
      )
    )
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Waiting on command and subagent.' }
        }),
        615
      )
    )
    lane.apply(
      lane.translator.notification(
        ANTIGRAVITY_CHILD_UPDATE_METHOD,
        {
          type: 'status',
          rootSessionId: SESSION_ID,
          childSessionId: 'sub-6',
          label: 'Worker',
          state: 'working',
          started: true
        },
        620
      )
    )
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({ sessionUpdate: 'usage_update', size: 100_000, used: 1_000 }),
        625
      )
    )
    await Promise.resolve()

    // First retry owns activity, then journal backpressure blocks the lane backlog.
    captured.publishRetry?.({ text: 'Retrying (attempt 1)…' })
    setRefuseWrites(true)
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'cmd-6',
          status: 'completed'
        }),
        630
      )
    )
    // progress() clears first retry and queues the remaining subagent wait behind the refused entry.
    slot.observeUpdate({
      sessionId: SESSION_ID,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'cmd-6',
        status: 'completed'
      }
    })
    // Before backpressure clears, a second retry takes ownership directly.
    captured.publishRetry?.({ text: 'Retrying (attempt 2)…' })
    expect(activities.at(-1)?.text).toBe('Retrying (attempt 2)…')

    // Draining the backlog must drop the stale passive wait instead of replacing the active retry.
    setRefuseWrites(false)
    lane.retry()
    expect(activities.at(-1)?.text).toBe('Retrying (attempt 2)…')

    // Once the second retry clears, syncing restores the remaining subagent wait.
    captured.publishRetry?.(null)
    expect(activities.at(-1)).toEqual({
      turnId: lane.openTurnId,
      text: 'Waiting on 1 subagent',
      backgroundWait: { backgroundTasks: 0, subagents: 1 }
    })
    slot.dispose()
  })

  it('preserves retry ownership when an empty text chunk re-enters start() for the same turn', async () => {
    const { activities, lane, slot, captured, setRefuseWrites } = createRetrySlotHarness(
      'gen-3',
      700
    )

    lane.apply(lane.translator.openPrompt('msg-7', 700).events)
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Dispatched worker.' }
        }),
        705
      )
    )
    lane.apply(
      lane.translator.notification(
        ANTIGRAVITY_CHILD_UPDATE_METHOD,
        {
          type: 'status',
          rootSessionId: SESSION_ID,
          childSessionId: 'sub-7',
          label: 'Worker',
          state: 'working',
          started: true
        },
        710
      )
    )
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({ sessionUpdate: 'usage_update', size: 100_000, used: 1_000 }),
        715
      )
    )
    await Promise.resolve()

    // Under backpressure, a thought chunk unsets modelStepEndedTurn and queues a passive clear.
    setRefuseWrites(true)
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'Resuming…' }
        }),
        720
      )
    )
    // Retry takes ownership, then an empty text chunk re-enters start() without triggering progress.
    captured.publishRetry?.({ text: 'Retrying…' })
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '' }
        }),
        725
      )
    )
    slot.observeUpdate({
      sessionId: SESSION_ID,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } }
    })

    // Draining the backlog must still suppress the queued passive clear and preserve retry.
    setRefuseWrites(false)
    lane.retry()
    expect(activities.at(-1)?.text).toBe('Retrying…')
    slot.dispose()
  })

  it('drops stale backpressured passive waits when a retry starts and preserves retry across user_message_chunk echo', async () => {
    const { activities, lane, slot, captured, setRefuseWrites } = createRetrySlotHarness(
      'gen-4',
      800
    )

    // Opening a prompt starts the retry observer before any user_message_chunk echo arrives.
    lane.apply(lane.translator.openPrompt('msg-8', 800).events)
    await Promise.resolve()
    captured.publishRetry?.({ text: 'Retrying initial request…' })
    expect(lane.translator.isRetryActivityActive()).toBe(true)

    // Echoed user_message_chunk must not reset retryActive via start().
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: 'Run work' }
        }),
        805
      )
    )
    expect(lane.translator.isRetryActivityActive()).toBe(true)

    // Retry clears, then background work starts and queues a passive wait under backpressure.
    captured.publishRetry?.(null)
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Working in background.' }
        }),
        810
      )
    )
    lane.apply(
      lane.translator.notification(
        ANTIGRAVITY_CHILD_UPDATE_METHOD,
        {
          type: 'status',
          rootSessionId: SESSION_ID,
          childSessionId: 'sub-8',
          label: 'Worker',
          state: 'working',
          started: true
        },
        815
      )
    )
    setRefuseWrites(true)
    lane.apply(
      lane.translator.notification(
        'session/update',
        sessionUpdate({ sessionUpdate: 'usage_update', size: 100_000, used: 1_000 }),
        820
      )
    )
    // Retry starts (dropping the queued stale wait), subagent finishes, then retry clears before drain.
    captured.publishRetry?.({ text: 'Retrying…' })
    lane.apply(
      lane.translator.notification(
        ANTIGRAVITY_CHILD_UPDATE_METHOD,
        {
          type: 'status',
          rootSessionId: SESSION_ID,
          childSessionId: 'sub-8',
          label: 'Worker',
          state: 'completed'
        },
        825
      )
    )
    captured.publishRetry?.(null)

    // Draining after retry clears must not replay the stale pre-retry passive wait.
    setRefuseWrites(false)
    lane.retry()
    expect(activities.at(-1)).toBeNull()
    slot.dispose()
  })
})
