import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createHookListenerState } from '../../listener-state'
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

it('tells ask_permission from ask_question', () => {
  const state = createHookListenerState()
  expect(
    normalizeAntigravityEvent(state, 'PreToolUse', '', 'pane', {
      toolCall: { name: 'ask_permission' }
    })
  ).toMatchObject({ state: 'waiting', waitKind: 'approval' })
  const other = createHookListenerState()
  expect(
    normalizeAntigravityEvent(other, 'PreToolUse', '', 'pane', {
      toolCall: { name: 'ask_question' }
    })
  ).toMatchObject({ state: 'waiting', waitKind: 'question' })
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
