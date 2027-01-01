import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { AGENT_STATUS_PERSISTED_HYDRATION_MODE } from '../../../agent-status/transport/agent-status-legacy-adapter'
import type { AgentHookEventPayload } from '../../listener-event'
import { admitLegacyAgentStatus, createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { normalizeAntigravityEvent } from './antigravity-events'
import { AntigravityHookTranscriptPrefetcher } from './antigravity-hook-transcript-prefetch'
import { withPrefetchedAntigravityTranscriptReads } from './antigravity-transcript-prefetch-scope'

it('lets a resumed process announce its same conversation against a retained ended row (#87239)', () => {
  const paneKey = 'tab-resume:22222222-2222-4222-8222-222222222222'
  const state = createHookListenerState()
  const conversationId = '22222222-2222-4222-8222-222222222222'

  // After agy exited, EndedAgentReconciliation kept only its resume identity.
  admitLegacyAgentStatus(
    state,
    'main-status-hydration',
    {
      paneKey,
      connectionId: null,
      source: 'antigravity',
      providerSession: { key: 'conversation_id', id: conversationId },
      providerSessionOnly: true,
      agentPresence: { agent: 'antigravity', ended: true },
      payload: { state: 'done', prompt: '', agentType: 'antigravity', sessionBoundary: true }
    },
    AGENT_STATUS_PERSISTED_HYDRATION_MODE
  )

  // The resumed agy's TUI reports the same conversation at idle: it must re-establish the row.
  expect(
    normalizeAntigravityEvent(state, 'TuiConversationChanged', '', paneKey, {
      agent_state: 'idle',
      conversationId
    })
  ).toMatchObject({
    agentType: 'antigravity',
    state: 'done',
    sessionBoundary: true
  })
})

it('keeps suppressing a same-conversation TUI report while the owner is still live (#87239)', () => {
  const paneKey = 'tab-live:33333333-3333-4333-8333-333333333333'
  const state = createHookListenerState()
  const conversationId = '33333333-3333-4333-8333-333333333333'

  admitLegacyAgentStatus(
    state,
    'main-status-hydration',
    {
      paneKey,
      connectionId: null,
      source: 'antigravity',
      providerSession: { key: 'conversation_id', id: conversationId },
      payload: {
        state: 'done',
        prompt: 'First turn',
        agentType: 'antigravity',
        sessionBoundary: true,
        lastAssistantMessage: 'Answer'
      }
    },
    AGENT_STATUS_PERSISTED_HYDRATION_MODE
  )

  // A live row's /btw-style TUI report is a no-op: prompt and last message stay intact.
  expect(
    normalizeAntigravityEvent(state, 'TuiConversationChanged', '', paneKey, {
      agent_state: 'idle',
      conversationId
    })
  ).toBeNull()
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

  // A transient error can recover while the command runs. A quota stop ends the turn.
  const cmdPane = 'tab-cmd:11111111-1111-4111-8111-111111111111'
  normalizeAntigravityEvent(state, 'PreToolUse', '', cmdPane, {
    conversationId: 'root-cmd',
    stepIdx: 1,
    toolCall: { name: 'run_command', args: { CommandLine: 'sleep 60' } }
  })
  const lead = 'generating and executing: RESOURCE_EXHAUSTED (code 429): '
  const individual =
    'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h30m0s.'
  const quota = lead + individual
  const transport = 'generating and executing: transport error (ResourceExhausted, HTTP 429): '
  const capacity = 'You have exhausted your capacity on this model. Your quota will reset after 4h.'
  const rate = 'Quota exceeded for requests per minute.'
  const stop = (error: string) =>
    normalizeAntigravityEvent(state, 'Stop', '', cmdPane, {
      conversationId: 'root-cmd',
      fullyIdle: false,
      terminationReason: 'ERROR',
      error
    })
  for (const error of [
    '429 rate limited',
    `${lead}Service busy`,
    `${lead}tool failed: ${individual}`,
    `${lead}Quota exceeded for requests per minute.`,
    'Error 429, Message: Requests per minute exceeded, Status: RESOURCE_EXHAUSTED',
    'invalid tool call: "Individual quota reached."',
    'MCP server gcp: tool failed: Quota exceeded for metric read_requests',
    `${transport}${rate}: RESOURCE_EXHAUSTED (code 429): ${rate}`,
    `${transport}Service busy: RESOURCE_EXHAUSTED (code 429): Service busy`,
    `${transport}MCP server gcp: tool failed: Quota exceeded for metric read_requests`,
    `tool failed: ${quota}`
  ]) {
    expect(stop(error)).toMatchObject({
      state: 'working',
      workingMode: undefined,
      mainAgent: undefined
    })
  }
  for (const error of [
    ...['4h', '2h30m0s', '45m'].map(
      (wait) => `${lead}Quota exhausted for this model. Your quota will reset after ${wait}.`
    ),
    quota,
    `${transport}${capacity}: RESOURCE_EXHAUSTED (code 429): ${capacity}`,
    `agent executor error: generating and executing: transport error (HTTP 429): ${individual}`,
    `generating and executing: transport error (ResourceExhausted): ${capacity}`,
    individual,
    '5-hour third-party usage limit reached. Resets in 3h.',
    'Weekly third-party usage limit reached. Resets in 2d.',
    'You have exhausted your quota on this model.',
    'Error 429, Message: You exceeded your current quota',
    'agent executor error: generating and executing: Error 429, Message: You exceeded your current quota',
    'RESOURCE_EXHAUSTED (code 429): Individual quota reached.'
  ]) {
    expect(stop(error), error).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      mainAgent: { state: 'done', outcome: 'failure' }
    })
  }
  for (const event of ['PreToolUse', 'PostToolUse']) {
    normalizeAntigravityEvent(state, event, '', cmdPane, {
      conversationId: 'root-cmd',
      stepIdx: 2,
      toolCall: { name: 'schedule' }
    })
  }
  expect(stop(quota)?.mainAgent).toBeUndefined()
  expect(
    normalizeAntigravityEvent(state, 'Stop', '', cmdPane, {
      conversationId: 'root-cmd',
      fullyIdle: false,
      terminationReason: 'NO_TOOL_CALL'
    })
  ).toMatchObject({ state: 'working', workingMode: 'monitoring', mainAgent: { state: 'done' } })

  // A helper may report after a cancelled root turn, without a live subagentParent.
  normalizeAntigravityEvent(state, 'Stop', '', cmdPane, {
    conversationId: 'root-cmd',
    fullyIdle: true,
    terminationReason: 'USER_CANCELED'
  })
  admitLegacyAgentStatus(
    state,
    'main-status-hydration',
    {
      paneKey: cmdPane,
      connectionId: null,
      providerSession: { key: 'conversation_id', id: 'root-cmd' },
      payload: { state: 'done', prompt: '', agentType: 'antigravity', interrupted: true }
    },
    AGENT_STATUS_PERSISTED_HYDRATION_MODE
  )
  normalizeAntigravityEvent(state, 'PreToolUse', '', cmdPane, {
    conversationId: 'kid',
    parentConversationId: 'root-cmd',
    toolCall: { name: 'view_file' }
  })
  normalizeAntigravityEvent(state, 'PreToolUse', '', cmdPane, {
    conversationId: 'root-cmd',
    stepIdx: 3,
    toolCall: { name: 'run_command' }
  })
  expect(stop(quota)?.mainAgent).toBeUndefined()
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

    // 6. A different agentProcess with no lock file of its own switches providerSession.id,
    // including when its first hook prefetches a transcript without a USER_EXPLICIT header.
    expect(
      await ingest('PreInvocation', { ...headless, lastUserInput: 'Headless process' }, procB)
    ).toMatchObject({
      providerSession: { id: headless.conversationId },
      payload: { state: 'working' }
    })
    const rawPath = join(dir, 'headless-raw.jsonl')
    await writeFile(rawPath, '{"source":"USER","type":"REQUEST","content":"Raw prompt"}\n')
    await ingest(
      'Stop',
      { conversationId: headless.conversationId, transcriptPath: rawPath, fullyIdle: true },
      procB
    )
    expect(
      await ingest(
        'PreToolUse',
        { conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', transcriptPath: rawPath },
        { ...procB, pid: 4003 }
      )
    ).toMatchObject({ payload: { state: 'working', prompt: 'Raw prompt' } })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('re-admits same-conversation TuiConversationChanged after exit or relay lag (#87239)', () => {
  const paneKey = 'tab-resume:11111111-1111-4111-8111-111111111111'
  const convId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const oldProc = { pid: 5001, platform: 'darwin' as const, startTime: 'Mon Dec 7 02:34:39 2026' }
  const newProc = { pid: 5002, platform: 'darwin' as const, startTime: 'Mon Dec 7 02:36:10 2026' }
  const state = createHookListenerState()

  const post = (
    proc: typeof oldProc | null,
    bindingStatusByPaneKey?: ReadonlyMap<string, AgentHookEventPayload>
  ) =>
    normalizeHookPayload(
      state,
      'antigravity',
      {
        paneKey,
        env: 'production',
        launchToken: 'tok-resume',
        ...(proc ? { agentProcess: proc } : {}),
        hook_event_name: 'TuiConversationChanged',
        payload: { conversation_id: convId, agent_state: 'idle' }
      },
      'production',
      bindingStatusByPaneKey ? { bindingStatusByPaneKey } : undefined
    )

  const row = (overrides: Partial<AgentHookEventPayload>): AgentHookEventPayload => ({
    paneKey,
    connectionId: null,
    source: 'antigravity',
    providerSession: { key: 'conversation_id', id: convId },
    payload: { state: 'done', prompt: 'Earlier prompt', agentType: 'antigravity' },
    ...overrides
  })
  const seed = (overrides: Partial<AgentHookEventPayload>) =>
    admitLegacyAgentStatus(
      state,
      'main-status-hydration',
      row(overrides),
      AGENT_STATUS_PERSISTED_HYDRATION_MODE
    )
  const expectedResumed = {
    source: 'antigravity',
    providerSession: { key: 'conversation_id', id: convId },
    agentPresence: { agent: 'antigravity', process: newProc, sessionOwner: true },
    payload: { agentType: 'antigravity', state: 'done', prompt: '', sessionBoundary: true }
  }

  // Live row keeps its accepted turn on same-conversation TuiConversationChanged.
  seed({ agentPresence: { agent: 'antigravity', process: oldProc, sessionOwner: true } })
  expect(post(oldProc)).toBeNull()

  // Ownerless done row (e.g. after PaneSleep.endOnSpawn) admits a live process to bind ownership,
  // while process-less reports, active working rows and idle boundaries stay suppressed.
  seed({ agentPresence: undefined })
  expect(post(null)).toBeNull()
  expect(post(newProc)).toMatchObject(expectedResumed)
  seed({
    agentPresence: undefined,
    payload: { state: 'working', prompt: 'Still running', agentType: 'antigravity' }
  })
  expect(post(newProc)).toBeNull()
  seed({
    agentPresence: undefined,
    payload: { state: 'done', prompt: '', agentType: 'antigravity', sessionBoundary: true }
  })
  expect(post(newProc)).toBeNull()

  // Dismissed live row stays hidden for same live process or process-less fallback, but admits replacement.
  seed({
    providerSessionOnly: true,
    agentPresence: { agent: 'antigravity', process: oldProc, sessionOwner: true }
  })
  expect(post(oldProc)).toBeNull()
  expect(post(null)).toBeNull()
  expect(post(newProc)).toMatchObject(expectedResumed)

  // Process-less Windows fallback dismissed row stays hidden on process-less redraw, admits newProc.
  seed({ providerSessionOnly: true, agentPresence: { agent: 'antigravity' } })
  expect(post(null)).toBeNull()
  expect(post(newProc)).toMatchObject(expectedResumed)

  // Retained ended row suppresses late ended oldProc while admitting newProc or process-less fallback.
  seed({
    providerSessionOnly: true,
    agentPresence: { agent: 'antigravity', process: oldProc, ended: true, resumeKept: true }
  })
  expect(post(oldProc)).toBeNull()
  expect(post(newProc)).toMatchObject(expectedResumed)
  expect(post(null)).toMatchObject({
    source: 'antigravity',
    providerSession: { key: 'conversation_id', id: convId },
    payload: { agentType: 'antigravity', state: 'done', prompt: '', sessionBoundary: true }
  })

  // Legacy WSL relay lag: a stale live per-provider row must yield to ended or cleared committed rows.
  seed({ agentPresence: { agent: 'antigravity', process: oldProc, sessionOwner: true } })
  const endedCommitted = new Map([
    [
      paneKey,
      row({
        providerSessionOnly: true,
        agentPresence: { agent: 'antigravity', process: oldProc, ended: true, resumeKept: true }
      })
    ]
  ])
  expect(post(newProc, endedCommitted)).toMatchObject(expectedResumed)
  expect(post(newProc, new Map())).toMatchObject(expectedResumed)
})

it('clears stale child work on root switch while keeping active root commands', () => {
  const state = createHookListenerState()
  const pre = (p: string, body: Record<string, unknown>, origin?: 'root' | 'child') =>
    normalizeAntigravityEvent(state, 'PreToolUse', '', p, body, { transcriptOrigin: origin })
  const stop = (p: string, body: Record<string, unknown>, origin?: 'root') =>
    normalizeAntigravityEvent(state, 'Stop', '', p, body, { transcriptOrigin: origin })
  const work = (p: string) => state.antigravityChildWorkByPaneKey.get(p)
  const seed = (paneKey: string, id: string, held = false) =>
    admitLegacyAgentStatus(
      state,
      'main-status-hydration',
      {
        paneKey,
        connectionId: null,
        source: 'antigravity',
        providerSession: { key: 'conversation_id', id },
        payload: {
          state: held ? 'working' : 'done',
          prompt: '',
          agentType: 'antigravity',
          ...(held ? { mainAgent: { state: 'done', stateStartedAt: 1 } } : {})
        }
      },
      AGENT_STATUS_PERSISTED_HYDRATION_MODE
    )
  const plain = { state: 'working', workingMode: undefined, mainAgent: undefined }
  const mon = { state: 'working', workingMode: 'monitoring', mainAgent: { state: 'done' } }
  const read = { state: 'working', toolName: 'read_file' }

  // subagentParent switch clears commands and helpersIdleAt; lastStatus clears openSubagents & unowned feedback.
  pre('p1', { conversationId: 'a', toolCall: { name: 'invoke_subagent' } })
  pre('p1', { conversationId: 'a', stepIdx: 1, toolCall: { name: 'run_command' } })
  expect(stop('p1', { conversationId: 'b', fullyIdle: false }, 'root')).toMatchObject(plain)
  expect(work('p1')).toBeUndefined()

  pre('p2', { conversationId: 'a', toolCall: { name: 'invoke_subagent' } })
  stop('p2', { conversationId: 'c1', parentConversationId: 'a', fullyIdle: true })
  stop('p2', { conversationId: 'b', fullyIdle: false }, 'root')
  expect(work('p2')).toBeUndefined()

  seed('p3', 'a')
  pre('p3', { conversationId: 'c1', parentConversationId: 'a' })
  pre('p3', { toolCall: { id: 'q0', name: 'ask_question' } })
  const r3 = pre('p3', { conversationId: 'b', toolCall: { name: 'read_file' } }, 'root')
  expect(r3).toMatchObject(read)
  expect(work('p3')).toBeUndefined()

  // Without ownerConversationId, foreign commands & feedback clear stale helpers; own command stays.
  pre('p4', { conversationId: 'a', stepIdx: 1, toolCall: { name: 'run_command' } })
  expect(stop('p4', { conversationId: 'a', fullyIdle: false })).toMatchObject(mon)
  pre('p4', { conversationId: 'c1' }, 'child')
  pre('p4', { conversationId: 'a', stepIdx: 5, toolCall: { id: 'q1', name: 'ask_question' } })
  const r4 = pre('p4', { conversationId: 'b', stepIdx: 1, toolCall: { name: 'read_file' } })
  expect(r4).toMatchObject(read)
  expect(stop('p4', { conversationId: 'b', fullyIdle: false })).toMatchObject(plain)
  expect(work('p4')).toBeUndefined()

  // Provisional grandchild parent keeps active real-root command; restart recovery reclaims conv-b.
  pre('p5', { conversationId: 'r', stepIdx: 1, toolCall: { name: 'run_command' } })
  pre('p5', { conversationId: 'gc', parentConversationId: 'mid' })
  expect(stop('p5', { conversationId: 'r', fullyIdle: false })).toMatchObject(mon)
  expect(work('p5')?.openSubagents).toBeUndefined()

  seed('p6', 'b', true)
  pre('p6', { conversationId: 'c0', rootConversationId: 'old' })
  const r6 = stop('p6', { conversationId: 'b', fullyIdle: false }, 'root')
  expect(r6).toMatchObject({ ...plain, mainAgent: { state: 'done' } })

  // The previous conversation's command ending after /new must not drop the new one's command.
  const [oldId, newId] = [
    '44444444-4444-4444-8444-444444444444',
    '55555555-5555-4555-8555-555555555555'
  ]
  const run = (conversationId: string, stepIdx: number) => ({
    conversationId,
    stepIdx,
    toolCall: { name: 'run_command' }
  })
  const send = (event: string, body: Record<string, unknown>) =>
    normalizeAntigravityEvent(state, event, '', 'p7', body, { transcriptOrigin: 'root' })
  pre('p7', run(oldId, 1), 'root')
  pre('p7', run(oldId, 3), 'root')
  expect(stop('p7', { conversationId: oldId, fullyIdle: false }, 'root')).toMatchObject(mon)
  send('TuiConversationChanged', { agent_state: 'idle', conversationId: newId })
  seed('p7', newId)
  send('PreInvocation', { conversationId: newId })
  pre('p7', run(newId, 2), 'root')
  send('PostToolUse', run(oldId, 1))
  seed('p7', oldId)
  send('PostToolUse', run(oldId, 3))
  expect(stop('p7', { conversationId: newId, fullyIdle: false }, 'root')).toMatchObject(mon)
})
