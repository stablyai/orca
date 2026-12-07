import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AGENT_STATUS_PERSISTED_HYDRATION_MODE } from '../../../agent-status/transport/agent-status-legacy-adapter'
import { admitLegacyAgentStatus, createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { normalizeAntigravityEvent } from './antigravity-events'

it('distinguishes a quota stop from a successful turn that mentions the same error', () => {
  const state = createHookListenerState()
  const stop = (payload: Record<string, unknown>) =>
    normalizeAntigravityEvent(state, 'Stop', '', 'pane', payload)
  const quotaStop = {
    terminationReason: 'ERROR',
    error: 'generating and executing: RESOURCE_EXHAUSTED (code 429): Individual quota reached.',
    last_assistant_message: 'Running the baseline benchmarks.'
  }

  expect(stop({ ...quotaStop, fullyIdle: false })).toMatchObject({
    state: 'working',
    mainAgent: undefined
  })
  expect(stop({ ...quotaStop, fullyIdle: true })).toMatchObject({
    state: 'done',
    lastAssistantMessage: quotaStop.error,
    mainAgent: { state: 'done', outcome: 'failure' }
  })

  normalizeAntigravityEvent(state, 'PreInvocation', 'Try again', 'pane', {})
  expect(
    stop({
      fullyIdle: true,
      terminationReason: 'NO_TOOL_CALL',
      last_assistant_message: quotaStop.error
    })
  ).toMatchObject({ state: 'done', lastAssistantMessage: quotaStop.error, mainAgent: undefined })
})

it('keeps the pane working when the coordinator parks on swarm_wait and drops swarm worker Stops', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-swarm-'))
  try {
    const rootTranscript = join(dir, 'root.jsonl')
    const secondRootTranscript = join(dir, 'root-b.jsonl')
    const workerTranscript = join(dir, 'worker.jsonl')
    const monitorTranscript = join(dir, 'monitor.jsonl')
    writeFileSync(
      rootTranscript,
      `${JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '/swarm fix bug' })}\n`
    )
    writeFileSync(
      secondRootTranscript,
      `${JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'New root task' })}\n`
    )
    writeFileSync(
      workerTranscript,
      `${JSON.stringify({ source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'Worker brief' })}\n`
    )
    writeFileSync(
      monitorTranscript,
      `${JSON.stringify({ source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'Monitor brief' })}\n`
    )

    const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'
    const state = createHookListenerState()
    const send = (event: string, _prompt: string, payload: Record<string, unknown>) =>
      normalizeHookPayload(
        state,
        'antigravity',
        {
          paneKey,
          env: 'production',
          hook_event_name: event,
          payload
        },
        'production'
      )?.payload ?? null

    // Coordinator spawns a worker with `swarm` and parks via `swarm_wait`.
    expect(
      send('PreInvocation', '/swarm fix bug', {
        conversationId: 'coord-1',
        lastUserInput: '/swarm fix bug',
        transcriptPath: rootTranscript
      })
    ).toMatchObject({ state: 'working' })
    send('PreToolUse', '', {
      conversationId: 'coord-1',
      transcriptPath: rootTranscript,
      toolCall: { name: 'swarm', args: { action: 'add', name: 'worker-1' } }
    })
    send('PreToolUse', '', {
      conversationId: 'coord-1',
      transcriptPath: rootTranscript,
      toolCall: { name: 'swarm_wait', args: { since: 1, mentions_only: true } }
    })
    send('PostToolUse', '', {
      conversationId: 'coord-1',
      transcriptPath: rootTranscript,
      toolCall: { name: 'swarm_wait', args: { since: 1, mentions_only: true } }
    })
    // A sibling tool in the same batch finishing after swarm_wait must not clear the park.
    send('PostToolUse', '', {
      conversationId: 'coord-1',
      transcriptPath: rootTranscript,
      toolCall: { name: 'post_message', args: { text: '@worker-1 go' } }
    })

    // Coordinator's Stop after swarm_wait stays working even when fullyIdle=true.
    const parked = send('Stop', '', {
      conversationId: 'coord-1',
      transcriptPath: rootTranscript,
      fullyIdle: true,
      terminationReason: 'TERMINAL_CUSTOM_HOOK'
    })
    expect(parked).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done' }
    })
    expect(parked?.mainAgent?.outcome).toBeUndefined()

    // Swarm worker running and parking on swarm_wait with fullyIdle=true never finishes the pane
    // and never opens helpersIdleAt for OSC 7501 done.
    expect(
      send('PreInvocation', '', { conversationId: 'worker-1', transcriptPath: workerTranscript })
    ).toBeNull()
    expect(
      send('PreToolUse', '', {
        conversationId: 'worker-1',
        transcriptPath: workerTranscript,
        toolCall: { name: 'swarm_wait', args: { since: 2 } }
      })
    ).toBeNull()
    expect(
      send('Stop', '', {
        conversationId: 'worker-1',
        transcriptPath: workerTranscript,
        fullyIdle: true,
        terminationReason: 'TERMINAL_CUSTOM_HOOK'
      })
    ).toBeNull()
    expect(state.antigravityChildWorkByPaneKey.get(paneKey)?.helpersIdleAt).toBeUndefined()

    // Another worker ending without swarm_wait while the coordinator is parked also keeps helpersIdleAt unset.
    expect(
      send('PreInvocation', '', { conversationId: 'worker-2', transcriptPath: workerTranscript })
    ).toBeNull()
    expect(
      send('Stop', '', {
        conversationId: 'worker-2',
        transcriptPath: workerTranscript,
        fullyIdle: true,
        terminationReason: 'NO_TOOL_CALL'
      })
    ).toBeNull()
    expect(state.antigravityChildWorkByPaneKey.get(paneKey)?.helpersIdleAt).toBeUndefined()

    // Coordinator wakes up, answers the user without swarm_wait, and finishes cleanly.
    send('PreInvocation', '', {
      conversationId: 'coord-1',
      lastUserInput: '/swarm fix bug',
      transcriptPath: rootTranscript
    })
    expect(
      send('Stop', '', {
        conversationId: 'coord-1',
        transcriptPath: rootTranscript,
        fullyIdle: true,
        terminationReason: 'NO_TOOL_CALL',
        last_assistant_message: 'All workers finished and the fix is merged.'
      })
    ).toMatchObject({
      state: 'done',
      lastAssistantMessage: 'All workers finished and the fix is merged.'
    })

    // A swarm_monitor cron tick after the coordinator finished must still be ignored.
    expect(
      send('PreInvocation', '', { conversationId: 'monitor-1', transcriptPath: monitorTranscript })
    ).toBeNull()
    expect(
      send('PreToolUse', '', {
        conversationId: 'monitor-1',
        transcriptPath: monitorTranscript,
        toolCall: { name: 'swarm_wait', args: { since: 5, mentions_only: true } }
      })
    ).toBeNull()
    expect(
      send('Stop', '', {
        conversationId: 'monitor-1',
        transcriptPath: monitorTranscript,
        fullyIdle: true,
        terminationReason: 'TERMINAL_CUSTOM_HOOK'
      })
    ).toBeNull()

    // A failed swarm_wait or a user cancellation still lets Stop settle as done.
    send('PreInvocation', 'Follow up', {
      conversationId: 'coord-1',
      lastUserInput: 'Follow up',
      transcriptPath: rootTranscript
    })
    send('PreToolUse', '', {
      conversationId: 'coord-1',
      transcriptPath: rootTranscript,
      toolCall: { name: 'swarm_wait', args: { since: -1 } }
    })
    send('PostToolUse', '', {
      conversationId: 'coord-1',
      transcriptPath: rootTranscript,
      toolCall: { name: 'swarm_wait', args: { since: -1 } },
      error: 'invalid since value'
    })
    expect(
      send('Stop', '', {
        conversationId: 'coord-1',
        transcriptPath: rootTranscript,
        fullyIdle: true,
        terminationReason: 'NO_TOOL_CALL',
        last_assistant_message: 'Done.'
      })
    ).toMatchObject({ state: 'done', lastAssistantMessage: 'Done.' })

    send('PreInvocation', 'Cancel test', {
      conversationId: 'coord-1',
      lastUserInput: 'Cancel test',
      transcriptPath: rootTranscript
    })
    send('PreToolUse', '', {
      conversationId: 'coord-1',
      transcriptPath: rootTranscript,
      toolCall: { name: 'swarm_wait', args: { since: 5 } }
    })
    expect(
      send('Stop', '', {
        conversationId: 'coord-1',
        transcriptPath: rootTranscript,
        fullyIdle: true,
        terminationReason: 'USER_CANCELED'
      })
    ).toMatchObject({ state: 'done' })

    // A proven new root conversation on the same pane is admitted even without lastUserInput
    // while the previous root still owns subagentParent.
    send('PreToolUse', '', {
      conversationId: 'coord-1',
      transcriptPath: rootTranscript,
      toolCall: { name: 'swarm', args: { action: 'status' } }
    })
    expect(
      send('PreInvocation', '', {
        conversationId: 'coord-2',
        transcriptPath: secondRootTranscript
      })
    ).toMatchObject({ state: 'working', prompt: 'New root task' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('recovers subagentParent across restarts from a restored helper-held row or child hook (#54976)', () => {
  const paneKey = 'tab-restart:11111111-1111-4111-8111-111111111111'
  const state = createHookListenerState()
  const now = 1_700_000_000_000

  // Simulate post-restart state: last-status.db restored the helper-held row while in-memory child work is empty.
  admitLegacyAgentStatus(
    state,
    'main-status-hydration',
    {
      paneKey,
      connectionId: null,
      restoredUnconfirmed: true,
      providerSession: { key: 'conversation_id', id: 'root-1' },
      payload: {
        state: 'working',
        prompt: 'Coordinate workers',
        agentType: 'antigravity',
        mainAgent: { state: 'done', stateStartedAt: now - 5_000 }
      }
    },
    AGENT_STATUS_PERSISTED_HYDRATION_MODE
  )

  // Parent runs a follow-up turn without launching a new subagent, then stops busy while existing subagents still run.
  expect(
    normalizeAntigravityEvent(state, 'PreInvocation', 'Manual follow-up', paneKey, {
      conversationId: 'root-1'
    })
  ).toMatchObject({ state: 'working', mainAgent: undefined })
  expect(state.antigravityChildWorkByPaneKey.get(paneKey)?.subagentParent).toBe('root-1')

  expect(
    normalizeAntigravityEvent(state, 'Stop', '', paneKey, {
      conversationId: 'root-1',
      fullyIdle: false,
      terminationReason: 'NO_TOOL_CALL'
    })
  ).toMatchObject({ state: 'working', mainAgent: { state: 'done' } })

  // A transient error Stop(fullyIdle=false) must not falsely claim mainAgent done.
  expect(
    normalizeAntigravityEvent(state, 'Stop', '', paneKey, {
      conversationId: 'root-1',
      fullyIdle: false,
      terminationReason: 'ERROR',
      error: '429 rate limited'
    })
  ).toMatchObject({ state: 'working', mainAgent: undefined })

  // Final fullyIdle Stop clears child work and completes the run.
  expect(
    normalizeAntigravityEvent(state, 'Stop', '', paneKey, {
      conversationId: 'root-1',
      fullyIdle: true,
      terminationReason: 'NO_TOOL_CALL'
    })
  ).toMatchObject({ state: 'done' })
  expect(state.antigravityChildWorkByPaneKey.get(paneKey)).toBeUndefined()

  // A nested child hook carrying only its intermediate parentConversationId preserves knownRootId.
  admitLegacyAgentStatus(
    state,
    'main-status-hydration',
    {
      paneKey,
      connectionId: null,
      restoredUnconfirmed: true,
      providerSession: { key: 'conversation_id', id: 'root-2' },
      payload: { state: 'working', prompt: 'Open run', agentType: 'antigravity' }
    },
    AGENT_STATUS_PERSISTED_HYDRATION_MODE
  )
  expect(
    normalizeAntigravityEvent(state, 'PreToolUse', '', paneKey, {
      conversationId: 'grandchild-1',
      parentConversationId: 'child-1',
      toolCall: { name: 'run_command', args: { CommandLine: 'sleep 10' } }
    })
  ).toBeNull()
  expect(state.antigravityChildWorkByPaneKey.get(paneKey)?.subagentParent).toBe('root-2')

  // Without a known root, parentConversationId acts as a provisional fallback: root-3's busy Stop
  // stays helper-held, yet a real root's terminal Stop with unknown origin is not dropped as child traffic.
  const fallbackPane = 'tab-fallback:11111111-1111-4111-8111-111111111111'
  expect(
    normalizeAntigravityEvent(state, 'PreToolUse', '', fallbackPane, {
      conversationId: 'child-only',
      parentConversationId: 'root-3',
      toolCall: { name: 'run_command', args: { CommandLine: 'sleep 10' } }
    })
  ).toBeNull()
  expect(state.antigravityChildWorkByPaneKey.get(fallbackPane)?.subagentParent).toBe('root-3')
  expect(
    normalizeAntigravityEvent(state, 'Stop', '', fallbackPane, {
      conversationId: 'root-3',
      fullyIdle: false,
      terminationReason: 'NO_TOOL_CALL'
    })
  ).toMatchObject({ state: 'working', mainAgent: { state: 'done' } })

  const nestedPane = 'tab-nested:11111111-1111-4111-8111-111111111111'
  expect(
    normalizeAntigravityEvent(state, 'PreToolUse', '', nestedPane, {
      conversationId: 'grandchild-only',
      parentConversationId: 'intermediate-child',
      toolCall: { name: 'run_command', args: { CommandLine: 'sleep 10' } }
    })
  ).toBeNull()
  expect(
    normalizeAntigravityEvent(state, 'Stop', '', nestedPane, {
      conversationId: 'real-root',
      fullyIdle: true,
      terminationReason: 'NO_TOOL_CALL'
    })
  ).toMatchObject({ state: 'done' })
  expect(state.antigravityChildWorkByPaneKey.get(nestedPane)).toBeUndefined()

  // A failed busy Stop with a pending background command must not claim mainAgent done or monitoring.
  const cmdPane = 'tab-cmd:11111111-1111-4111-8111-111111111111'
  normalizeAntigravityEvent(state, 'PreToolUse', '', cmdPane, {
    conversationId: 'root-cmd',
    stepIdx: 1,
    toolCall: { name: 'run_command', args: { CommandLine: 'sleep 60' } }
  })
  expect(
    normalizeAntigravityEvent(state, 'Stop', '', cmdPane, {
      conversationId: 'root-cmd',
      fullyIdle: false,
      terminationReason: 'ERROR',
      error: '429 rate limited'
    })
  ).toMatchObject({ state: 'working', workingMode: undefined, mainAgent: undefined })
})

it('does not park on a failed swarm_wait when error PostToolUse arrives before PreToolUse, while keeping successful parking and out-of-order run_command cleanup intact', () => {
  const state = createHookListenerState()
  const paneKey = 'tab-ooo:11111111-1111-4111-8111-111111111111'
  const send = (event: string, payload: Record<string, unknown>) =>
    normalizeAntigravityEvent(state, event, '', paneKey, payload)

  // Parent turn: detached error PostToolUse arrives before its PreToolUse, followed by idle Stop -> done.
  send('PreInvocation', { conversationId: 'coord-ooo' })
  send('PostToolUse', {
    conversationId: 'coord-ooo',
    toolCall: { name: 'swarm_wait', args: { since: -1 } },
    error: 'invalid since value'
  })
  send('PreToolUse', {
    conversationId: 'coord-ooo',
    toolCall: { name: 'swarm_wait', args: { since: -1 } }
  })
  expect(
    send('Stop', {
      conversationId: 'coord-ooo',
      fullyIdle: true,
      terminationReason: 'NO_TOOL_CALL',
      last_assistant_message: 'Finished after error.'
    })
  ).toMatchObject({ state: 'done', lastAssistantMessage: 'Finished after error.' })

  // A failed out-of-order swarm_wait followed by a successful retry in the same turn still parks.
  send('PreInvocation', { conversationId: 'coord-ooo' })
  send('PostToolUse', {
    conversationId: 'coord-ooo',
    stepIdx: 1,
    toolCall: { name: 'swarm_wait', args: { since: -1 } },
    error: 'invalid since value'
  })
  send('PreToolUse', {
    conversationId: 'coord-ooo',
    stepIdx: 1,
    toolCall: { name: 'swarm_wait', args: { since: -1 } }
  })
  send('PreToolUse', {
    conversationId: 'coord-ooo',
    stepIdx: 2,
    toolCall: { name: 'swarm_wait', args: { since: 5 } }
  })
  send('PostToolUse', {
    conversationId: 'coord-ooo',
    stepIdx: 2,
    toolCall: { name: 'swarm_wait', args: { since: 5 } }
  })
  expect(
    send('Stop', {
      conversationId: 'coord-ooo',
      fullyIdle: true,
      terminationReason: 'TERMINAL_CUSTOM_HOOK'
    })
  ).toMatchObject({ state: 'working', mainAgent: { state: 'done' } })

  // An older failed PostToolUse arriving after a successful retry must not clear the retry's park.
  send('PreInvocation', { conversationId: 'coord-ooo' })
  send('PreToolUse', {
    conversationId: 'coord-ooo',
    stepIdx: 10,
    toolCall: { name: 'swarm_wait', args: { since: -1 } }
  })
  send('PreToolUse', {
    conversationId: 'coord-ooo',
    stepIdx: 11,
    toolCall: { name: 'swarm_wait', args: { since: 5 } }
  })
  send('PostToolUse', {
    conversationId: 'coord-ooo',
    stepIdx: 11,
    toolCall: { name: 'swarm_wait', args: { since: 5 } }
  })
  send('PostToolUse', {
    conversationId: 'coord-ooo',
    stepIdx: 10,
    toolCall: { name: 'swarm_wait', args: { since: -1 } },
    error: 'invalid since value'
  })
  expect(
    send('Stop', {
      conversationId: 'coord-ooo',
      fullyIdle: true,
      terminationReason: 'TERMINAL_CUSTOM_HOOK'
    })
  ).toMatchObject({ state: 'working', mainAgent: { state: 'done' } })

  // Child turn: delayed PreToolUse after an idle Stop must not reopen the finished child or clear helpersIdleAt;
  // genuine new work is admitted on the next child PreInvocation.
  const childPane = 'tab-child-ooo:11111111-1111-4111-8111-111111111111'
  normalizeAntigravityEvent(state, 'PreInvocation', '', childPane, {
    conversationId: 'root-child-ooo'
  })
  normalizeAntigravityEvent(state, 'PreToolUse', '', childPane, {
    conversationId: 'root-child-ooo',
    toolCall: { name: 'swarm', args: { action: 'add' } }
  })
  normalizeAntigravityEvent(state, 'PreInvocation', '', childPane, {
    conversationId: 'worker-ooo',
    parentConversationId: 'root-child-ooo'
  })
  normalizeAntigravityEvent(state, 'PostToolUse', '', childPane, {
    conversationId: 'worker-ooo',
    parentConversationId: 'root-child-ooo',
    toolCall: { name: 'swarm_wait', args: { since: -1 } },
    error: 'invalid since value'
  })
  normalizeAntigravityEvent(state, 'Stop', '', childPane, {
    conversationId: 'worker-ooo',
    parentConversationId: 'root-child-ooo',
    fullyIdle: true,
    terminationReason: 'NO_TOOL_CALL'
  })
  const idleAfterChildStop = state.antigravityChildWorkByPaneKey.get(childPane)?.helpersIdleAt
  expect(idleAfterChildStop).toEqual(expect.any(Number))
  normalizeAntigravityEvent(state, 'PreToolUse', '', childPane, {
    conversationId: 'worker-ooo',
    parentConversationId: 'root-child-ooo',
    toolCall: { name: 'swarm_wait', args: { since: -1 } }
  })
  expect(state.antigravityChildWorkByPaneKey.get(childPane)?.helpersIdleAt).toBe(idleAfterChildStop)
  expect(state.antigravityChildWorkByPaneKey.get(childPane)?.openSubagents?.size ?? 0).toBe(0)

  // Next child PreInvocation clears completion state and admits genuine new work.
  normalizeAntigravityEvent(state, 'PreInvocation', '', childPane, {
    conversationId: 'worker-ooo',
    parentConversationId: 'root-child-ooo'
  })
  expect(state.antigravityChildWorkByPaneKey.get(childPane)?.helpersIdleAt).toBeUndefined()
  expect(state.antigravityChildWorkByPaneKey.get(childPane)?.openSubagents?.has('worker-ooo')).toBe(
    true
  )

  // Out-of-order run_command PostToolUse before PreToolUse does not leave a stale open command.
  const cmdPane = 'tab-cmd-ooo:11111111-1111-4111-8111-111111111111'
  normalizeAntigravityEvent(state, 'PostToolUse', '', cmdPane, {
    conversationId: 'root-cmd-ooo',
    stepIdx: 4,
    toolCall: { name: 'run_command', args: { CommandLine: 'echo hi' } }
  })
  normalizeAntigravityEvent(state, 'PreToolUse', '', cmdPane, {
    conversationId: 'root-cmd-ooo',
    stepIdx: 4,
    toolCall: { name: 'run_command', args: { CommandLine: 'echo hi' } }
  })
  expect(state.antigravityChildWorkByPaneKey.get(cmdPane)?.commands?.size ?? 0).toBe(0)
})
