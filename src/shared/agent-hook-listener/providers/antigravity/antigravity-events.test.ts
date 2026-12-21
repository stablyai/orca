import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { AGENT_STATUS_PERSISTED_HYDRATION_MODE } from '../../../agent-status/transport/agent-status-legacy-adapter'
import { admitLegacyAgentStatus, createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { normalizeAntigravityEvent } from './antigravity-events'
import { ANTIGRAVITY_TUI_CONVERSATION_EVENT } from './antigravity-event-rules'
import { AntigravityHookTranscriptPrefetcher } from './antigravity-hook-transcript-prefetch'
import { withPrefetchedAntigravityTranscriptReads } from './antigravity-transcript-prefetch-scope'

it('tracks idle TUI conversation switches, drops replays/non-idle ticks, strips bogus transcript paths, and guards completed transcripts', () => {
  const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'
  const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const transcriptA = '/tmp/agy-completed-a/transcript.jsonl'
  const state = createHookListenerState()
  const send = (
    id: string,
    opts: { agentState?: string; isReplay?: boolean; path?: string } = {}
  ) =>
    normalizeHookPayload(
      state,
      'antigravity',
      {
        paneKey,
        env: 'production',
        launchToken: 't',
        agentProcess: { pid: 123, platform: 'darwin', startTime: 'Mon Dec 7 02:34:39 2026' },
        hook_event_name: ANTIGRAVITY_TUI_CONVERSATION_EVENT,
        payload: {
          conversation_id: id,
          agent_state: opts.agentState ?? 'idle',
          ...(opts.path ? { transcript_path: opts.path } : {})
        }
      },
      'production',
      { isReplay: opts.isReplay }
    )
  expect(send(a, { agentState: 'working' })).toBeNull()
  expect(send('not-a-uuid')).toBeNull()
  const first = send(a, { path: `/brain/${a}/t.jsonl` })
  expect(first?.providerSession).toEqual({ key: 'conversation_id', id: a })
  admitLegacyAgentStatus(
    state,
    'main-status-hydration',
    first!,
    AGENT_STATUS_PERSISTED_HYDRATION_MODE
  )
  state.lastPromptByPaneKey.set(paneKey, 'Earlier prompt')
  state.antigravityCompletedTranscriptByPaneKey.set(paneKey, transcriptA)
  expect(send(a)).toBeNull()
  expect(send(b, { isReplay: true })).toBeNull()
  const switched = send(b, { path: `/brain/${b}/t.jsonl` })
  expect(switched).toMatchObject({
    providerSession: { key: 'conversation_id', id: b },
    payload: { state: 'done', prompt: '', sessionBoundary: true }
  })
  expect(switched?.providerSession?.transcriptPath).toBeUndefined()
  expect(state.lastPromptByPaneKey.has(paneKey)).toBe(false)
  expect(state.antigravityCompletedTranscriptByPaneKey.get(paneKey)).toBe(transcriptA)
  expect(
    normalizeAntigravityEvent(state, 'PostToolUse', '', paneKey, {
      conversationId: a,
      transcriptPath: transcriptA,
      toolCall: { name: 'read_file', args: {} }
    })
  ).toBeNull()
})

it('distinguishes a quota stop from a successful turn that mentions the same error', () => {
  const state = createHookListenerState()
  const stop = (payload: Record<string, unknown>) =>
    normalizeAntigravityEvent(state, 'Stop', '', 'pane', payload)
  const quotaStop = {
    terminationReason: 'ERROR',
    error:
      'generating and executing: RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 2h30m0s.',
    model: 'gemini-4-neon-high',
    last_assistant_message: 'Running the baseline benchmarks.'
  }

  expect(stop({ ...quotaStop, fullyIdle: false })).toMatchObject({
    state: 'working',
    model: 'gemini-4-neon-high',
    mainAgent: undefined
  })
  expect(stop({ ...quotaStop, fullyIdle: true })).toMatchObject({
    state: 'done',
    model: 'gemini-4-neon-high',
    lastAssistantMessage: quotaStop.error,
    mainAgent: {
      state: 'done',
      outcome: 'failure',
      failure: { error: 'error', message: quotaStop.error }
    }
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

it('drops /btw side conversations via presence locks while admitting subagents, /new, /resume, and new processes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-agy-btw-'))
  try {
    const presenceDir = join(dir, 'presence')
    await mkdir(presenceDir, { recursive: true })
    const makeSession = async (id: string, content: string, isSystem = false) => {
      const transcriptPath = join(dir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl')
      await mkdir(dirname(transcriptPath), { recursive: true })
      const rec = isSystem
        ? { source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content }
        : { source: 'USER_EXPLICIT', type: 'USER_INPUT', content }
      await writeFile(transcriptPath, `${JSON.stringify(rec)}\n`)
      return { conversationId: id, transcriptPath }
    }
    const writeLock = (id: string) => writeFile(join(presenceDir, `${id}.lock`), '')

    const paneKey = 'tab-btw:11111111-1111-4111-8111-111111111111'
    const procA = { pid: 4001, platform: 'darwin' as const, startTime: 'Mon Dec 7 02:34:39 2026' }
    const procB = { pid: 4002, platform: 'darwin' as const, startTime: 'Mon Dec 7 02:35:10 2026' }
    const main = await makeSession('11111111-1111-4111-8111-111111111111', 'Investigate main bug')
    const btwWork = await makeSession('22222222-2222-4222-8222-222222222222', 'Side while working')
    const btwIdle = await makeSession('33333333-3333-4333-8333-333333333333', 'Side while idle')
    const resumed = await makeSession('55555555-5555-4555-8555-555555555555', 'Resumed session')
    const headless = await makeSession('66666666-6666-4666-8666-666666666666', 'Headless process')
    const child = await makeSession('77777777-7777-4777-8777-777777777777', 'Subagent brief', true)

    const state = createHookListenerState()
    const prefetcher = new AntigravityHookTranscriptPrefetcher()
    const childWork = () => state.antigravityChildWorkByPaneKey.get(paneKey)
    const status = () => state.lastStatusByPaneKey.get(paneKey)
    const ingest = async (event: string, payload: Record<string, unknown>, proc = procA) => {
      const body = {
        paneKey,
        env: 'production',
        launchToken: 'tok-btw',
        agentProcess: proc,
        hook_event_name: event,
        payload
      }
      const { reads, release } = await prefetcher.prefetch(state, body)
      try {
        const res = withPrefetchedAntigravityTranscriptReads(reads, () =>
          normalizeHookPayload(state, 'antigravity', body, 'production')
        )
        if (res) {
          admitLegacyAgentStatus(
            state,
            'main-status-hydration',
            res,
            AGENT_STATUS_PERSISTED_HYDRATION_MODE
          )
        }
        return res
      } finally {
        release()
      }
    }

    // agy never deletes lock files: the resumed conversation's is left from an earlier foreground run.
    await writeLock(resumed.conversationId)
    // 1. Main working with background command + busy Stop: same-process /btw preserves state & commands.
    await writeLock(main.conversationId)
    await ingest('PreInvocation', { ...main, lastUserInput: 'Investigate main bug' })
    await ingest('PreToolUse', {
      ...main,
      stepIdx: 1,
      toolCall: { name: 'run_command', args: { CommandLine: 'pnpm test' } }
    })
    expect(await ingest('Stop', { ...main, fullyIdle: false })).toMatchObject({
      payload: { state: 'working' }
    })
    expect(
      await ingest('PreInvocation', { ...btwWork, lastUserInput: 'Side while working' })
    ).toBeNull()
    expect(
      await ingest('Stop', { ...btwWork, fullyIdle: true, last_assistant_message: 'Btw' })
    ).toBeNull()
    expect(status()).toMatchObject({
      providerSession: { id: main.conversationId },
      payload: { state: 'working', prompt: 'Investigate main bug' }
    })
    expect(childWork()?.commands?.has(`${main.conversationId}:1`)).toBe(true)

    // 2. Real subagent (SYSTEM transcript, never creates a lock file) is still tracked.
    expect(await ingest('PreInvocation', child)).toBeNull()
    expect(childWork()?.openSubagents?.has(child.conversationId)).toBe(true)
    // A subagent whose transcript is not flushed yet, or whose hook omits it, still counts as child work.
    const unflushedChild = {
      conversationId: '88888888-8888-4888-8888-888888888888',
      transcriptPath: join(dir, 'brain', '88888888-8888-4888-8888-888888888888', 'missing.jsonl')
    }
    expect(await ingest('PreInvocation', unflushedChild)).toBeNull()
    expect(
      await ingest('PreInvocation', { conversationId: '99999999-9999-4999-8999-999999999999' })
    ).toBeNull()
    expect([...(childWork()?.openSubagents ?? [])]).toEqual([
      child.conversationId,
      unflushedChild.conversationId,
      '99999999-9999-4999-8999-999999999999'
    ])

    // 3. /btw while main is idle preserves providerSession.id and lastAssistantMessage.
    expect(
      await ingest('Stop', { ...main, fullyIdle: true, last_assistant_message: 'Main done.' })
    ).toMatchObject({ payload: { state: 'done', lastAssistantMessage: 'Main done.' } })
    expect(
      await ingest('PreInvocation', { ...btwIdle, lastUserInput: 'Side while idle' })
    ).toBeNull()
    expect(
      await ingest('Stop', { ...btwIdle, fullyIdle: true, last_assistant_message: 'Idle btw' })
    ).toBeNull()
    expect(status()).toMatchObject({
      providerSession: { id: main.conversationId },
      payload: { state: 'done', lastAssistantMessage: 'Main done.' }
    })

    // 4. /new creates its own lock file beside main's, and switches providerSession.id.
    const fresh = await makeSession('44444444-4444-4444-8444-444444444444', 'Fresh session')
    await writeLock(fresh.conversationId)
    expect(
      await ingest('PreInvocation', { ...fresh, lastUserInput: 'Fresh session' })
    ).toMatchObject({
      providerSession: { id: fresh.conversationId },
      payload: { state: 'working', prompt: 'Fresh session' }
    })

    // 5. /resume of a conversation with a lock file from an earlier run switches providerSession.id.
    expect(
      await ingest('PreInvocation', { ...resumed, lastUserInput: 'Resumed session' })
    ).toMatchObject({
      providerSession: { id: resumed.conversationId },
      payload: { state: 'working' }
    })

    // 6. A different agentProcess with no lock file of its own switches providerSession.id.
    expect(
      await ingest('PreInvocation', { ...headless, lastUserInput: 'Headless process' }, procB)
    ).toMatchObject({
      providerSession: { id: headless.conversationId },
      payload: { state: 'working' }
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('keeps ask_question/ask_permission waiting across unrelated background tool PostToolUse and clears symmetrically on its own end, cancel, or Stop (#61854)', () => {
  const paneKey = 'tab-feedback:11111111-1111-4111-8111-111111111111'
  const state = createHookListenerState()
  const conv = 'conv-feedback-1'
  const send = (event: string, payload: Record<string, unknown>) =>
    normalizeAntigravityEvent(state, event, '', paneKey, { conversationId: conv, ...payload })

  send('PreInvocation', { lastUserInput: 'Coordinate workers' })
  // Background run_command starts before ask_question opens.
  expect(
    send('PreToolUse', {
      stepIdx: 1,
      toolCall: { id: 'call-cmd', name: 'run_command', args: { CommandLine: 'pnpm test' } }
    })
  ).toMatchObject({ state: 'working', toolName: 'run_command' })

  expect(
    send('PreToolUse', {
      stepIdx: 2,
      toolCall: {
        id: 'call-ask',
        name: 'ask_question',
        args: { question: 'Which option?' }
      }
    })
  ).toMatchObject({ state: 'waiting', toolName: 'ask_question' })

  // Background run_command finishes while ask_question is still open: must stay waiting.
  expect(
    send('PostToolUse', {
      stepIdx: 1,
      toolCall: { id: 'call-cmd', name: 'run_command', args: { CommandLine: 'pnpm test' } }
    })
  ).toMatchObject({ state: 'waiting', toolName: 'ask_question' })

  // Matching PostToolUse for ask_question clears waiting symmetrically back to working.
  expect(
    send('PostToolUse', {
      stepIdx: 2,
      toolCall: { id: 'call-ask', name: 'ask_question', args: { question: 'Which option?' } }
    })
  ).toMatchObject({ state: 'working' })

  // Canceled/errored PostToolUse also clears the wait.
  expect(
    send('PreToolUse', {
      stepIdx: 3,
      toolCall: { id: 'call-perm', name: 'ask_permission', args: { Action: 'Run' } }
    })
  ).toMatchObject({ state: 'waiting', toolName: 'ask_permission' })
  expect(
    send('PostToolUse', {
      stepIdx: 3,
      toolCall: { id: 'call-perm', name: 'ask_permission', args: { Action: 'Run' } },
      error: 'canceled by user'
    })
  ).toMatchObject({ state: 'working' })

  // Overlapping ask_question + ask_permission on the same stepIdx (even without callId) keeps each call's preview paired with its toolName.
  expect(
    send('PreToolUse', {
      stepIdx: 4,
      toolCall: { name: 'ask_question', args: { question: 'Pick?' } }
    })
  ).toMatchObject({ state: 'waiting', toolName: 'ask_question', toolInput: 'Pick?' })
  expect(
    send('PreToolUse', {
      stepIdx: 4,
      toolCall: { name: 'ask_permission', args: { Action: 'Run' } }
    })
  ).toMatchObject({ state: 'waiting', toolName: 'ask_question', toolInput: 'Pick?' })
  expect(
    send('PostToolUse', {
      stepIdx: 4,
      toolCall: { name: 'ask_question', args: { question: 'Pick?' } }
    })
  ).toMatchObject({ state: 'waiting', toolName: 'ask_permission', toolInput: 'Run' })
  expect(
    send('PostToolUse', {
      stepIdx: 4,
      toolCall: { name: 'ask_permission', args: { Action: 'Run' } }
    })
  ).toMatchObject({ state: 'working' })

  // Missing PostToolUse recovery: a later model step (higher stepIdx) evicts an unclosed earlier prompt.
  expect(
    send('PreToolUse', {
      stepIdx: 4,
      toolCall: { id: 'call-ask-missed', name: 'ask_question', args: { question: 'Retry?' } }
    })
  ).toMatchObject({ state: 'waiting', toolName: 'ask_question' })
  expect(
    send('PreToolUse', {
      stepIdx: 5,
      toolCall: { id: 'call-next', name: 'read_file', args: { Path: 'b.ts' } }
    })
  ).toMatchObject({ state: 'working', toolName: 'read_file' })

  // Stop (e.g. USER_CANCELED) clears any unclosed feedback tool so the next turn is not wedged.
  expect(
    send('PreToolUse', {
      stepIdx: 5,
      toolCall: { id: 'call-ask-cancel', name: 'ask_question', args: { question: 'Continue?' } }
    })
  ).toMatchObject({ state: 'waiting' })
  expect(send('Stop', { fullyIdle: true, terminationReason: 'USER_CANCELED' })).toMatchObject({
    state: 'done',
    interrupted: true,
    mainAgent: { state: 'done', outcome: 'cancellation' }
  })
  expect(
    send('PreToolUse', {
      stepIdx: 6,
      toolCall: { id: 'call-read', name: 'read_file', args: { Path: 'a.ts' } }
    })
  ).toMatchObject({ state: 'working' })
})

it('surfaces active Antigravity subagents and approval waits while hiding swarm_wait sleepers and resetting on TuiConversationChanged', () => {
  const paneKey = 'tab-roster:11111111-1111-4111-8111-111111111111'
  const rootA = '11111111-1111-4111-8111-111111111111'
  const rootB = '22222222-2222-4222-8222-222222222222'
  const state = createHookListenerState()

  const send = (event: string, payload: Record<string, unknown>) =>
    normalizeHookPayload(
      state,
      'antigravity',
      { paneKey, env: 'production', hook_event_name: event, payload },
      'production'
    )

  const admit = (event: string, payload: Record<string, unknown>) => {
    const res = send(event, payload)
    if (res) {
      admitLegacyAgentStatus(
        state,
        'main-status-hydration',
        res,
        AGENT_STATUS_PERSISTED_HYDRATION_MODE
      )
    }
    return res
  }

  expect(
    admit('PreInvocation', {
      conversationId: rootA,
      lastUserInput: '/swarm build feature',
      model: 'gemini-3.5-pro'
    })?.payload
  ).toMatchObject({ state: 'working', model: 'gemini-3.5-pro', subagents: undefined })

  // SubagentStart surfaces an active worker immediately.
  const started = admit('SubagentStart', {
    conversationId: rootA,
    agent_id: 'worker-alpha',
    agent_name: 'core-data',
    agent_type: 'worker',
    model: 'gemini-3.5-flash'
  })
  expect(started?.payload.subagents).toEqual([
    expect.objectContaining({
      id: 'worker-alpha',
      description: 'core-data',
      agentType: 'worker',
      model: 'gemini-3.5-flash',
      state: 'working'
    })
  ])

  // Child tool activity and approval wait update the roster while keeping child hooks silent (null).
  expect(
    send('PreToolUse', {
      conversationId: 'worker-alpha',
      parentConversationId: rootA,
      toolCall: { id: 'c1', name: 'ask_permission', args: { Action: 'Run tests' } }
    })
  ).toBeNull()
  expect(
    send('PreInvocation', {
      conversationId: 'worker-beta',
      parentConversationId: rootA,
      member_name: 'swarm-ui',
      model: 'gemini-3.5-pro'
    })
  ).toBeNull()
  expect(
    send('PreToolUse', {
      conversationId: 'worker-beta',
      parentConversationId: rootA,
      toolCall: { id: 'c2', name: 'swarm_wait', args: { since: 1 } }
    })
  ).toBeNull()
  expect(
    send('Stop', {
      conversationId: 'worker-beta',
      parentConversationId: rootA,
      fullyIdle: true,
      terminationReason: 'TERMINAL_CUSTOM_HOOK'
    })
  ).toBeNull()

  // Coordinator parks on swarm_wait: active waiting worker stays visible, sleeping worker is hidden, park hold preserved.
  admit('PreToolUse', {
    conversationId: rootA,
    toolCall: { name: 'swarm_wait', args: { since: 2 } }
  })
  const parked = admit('Stop', {
    conversationId: rootA,
    fullyIdle: true,
    terminationReason: 'TERMINAL_CUSTOM_HOOK'
  })
  expect(parked?.payload).toMatchObject({
    state: 'working',
    mainAgent: { state: 'done' },
    subagents: [
      expect.objectContaining({
        id: 'worker-alpha',
        description: 'core-data',
        state: 'waiting'
      })
    ]
  })
  expect(parked?.payload.subagents).toHaveLength(1)

  // SubagentStop removes the worker cleanly.
  const afterStop = admit('SubagentStop', {
    conversationId: rootA,
    agent_id: 'worker-alpha'
  })
  expect(afterStop?.payload.subagents).toBeUndefined()

  // Switching conversations via TuiConversationChanged resets the roster completely.
  const gammaStart = admit('SubagentStart', {
    conversationId: rootA,
    agent_id: 'worker-gamma',
    agent_name: 'verifier'
  })
  expect(gammaStart?.payload.subagents).toHaveLength(1)
  expect(state.antigravityChildWorkByPaneKey.get(paneKey)?.subagentRoster?.size).toBe(2)
  const switched = admit(ANTIGRAVITY_TUI_CONVERSATION_EVENT, {
    conversation_id: rootB,
    agent_state: 'idle'
  })
  expect(switched?.payload).toMatchObject({ state: 'done', sessionBoundary: true })
  expect(state.antigravityChildWorkByPaneKey.has(paneKey)).toBe(false)
})
