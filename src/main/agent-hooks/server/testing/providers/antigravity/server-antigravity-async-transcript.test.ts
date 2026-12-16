import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsModule from 'node:fs'
import type * as FsPromisesModule from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import type { AgentHookRelayEnvelope } from '../../../../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { RelayAgentHookServer } from '../../../../../../wsl-guest/agent-hooks/server/agent-hook-server'
import { buildBody, PANE, postHookEvent, recentTs } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const probe = vi.hoisted(() => {
  const syncCalls: string[] = []
  const asyncOpens: string[] = []
  const heldOpens: (() => void)[] = []
  return {
    watchPrefix: '',
    syncCalls,
    asyncOpens,
    holdNextAsyncOpen: false,
    heldOpens
  }
})

function matchesWatch(pathLike: unknown): boolean {
  return (
    probe.watchPrefix.length > 0 &&
    typeof pathLike === 'string' &&
    pathLike.startsWith(probe.watchPrefix)
  )
}

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof FsModule>()
  return {
    ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      if (matchesWatch(args[0])) {
        probe.syncCalls.push(`openSync:${String(args[0])}`)
      }
      return actual.openSync(...args)
    },
    statSync: (...args: Parameters<typeof actual.statSync>) => {
      if (matchesWatch(args[0])) {
        probe.syncCalls.push(`statSync:${String(args[0])}`)
      }
      return actual.statSync(...args)
    },
    lstatSync: (...args: Parameters<typeof actual.lstatSync>) => {
      if (matchesWatch(args[0])) {
        probe.syncCalls.push(`lstatSync:${String(args[0])}`)
      }
      return actual.lstatSync(...args)
    },
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      if (matchesWatch(args[0])) {
        probe.syncCalls.push(`readFileSync:${String(args[0])}`)
      }
      return actual.readFileSync(...args)
    }
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromisesModule>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (matchesWatch(args[0])) {
        probe.asyncOpens.push(String(args[0]))
        if (probe.holdNextAsyncOpen) {
          probe.holdNextAsyncOpen = false
          await new Promise<void>((resolve) => {
            probe.heldOpens.push(resolve)
          })
        }
      }
      return actual.open(...args)
    }
  }
})

let root: string
let transcriptsDir: string
let rootTranscript: string
let workerTranscript: string
let server: AgentHookServer

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-agy-async-'))
  const rootTranscriptDir = join(root, 'transcripts')
  transcriptsDir = rootTranscriptDir
  rootTranscript = join(transcriptsDir, 'transcript_full.jsonl')
  workerTranscript = join(transcriptsDir, 'worker_transcript_full.jsonl')
  mkdirSync(transcriptsDir, { recursive: true })
  writeFileSync(
    rootTranscript,
    `${[
      JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>Fix Windows hook freeze</USER_REQUEST>'
      }),
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Done fixing hooks.' }] }
      })
    ].join('\n')}\n`
  )
  writeFileSync(
    workerTranscript,
    `${JSON.stringify({ source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'Subagent brief' })}\n`
  )
  probe.watchPrefix = transcriptsDir
  probe.syncCalls = []
  probe.asyncOpens = []
  probe.holdNextAsyncOpen = false
  probe.heldOpens = []
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(root, 'orca') })
})

afterEach(() => {
  probe.watchPrefix = ''
  probe.holdNextAsyncOpen = false
  for (const release of probe.heldOpens.splice(0)) {
    release()
  }
  server.stop()
  rmSync(root, { recursive: true, force: true })
})

async function postAntigravity(
  eventName: string,
  payload: Record<string, unknown>
): Promise<Response> {
  return postHookEvent(
    server,
    buildBody(payload, { hookEventName: eventName }),
    '/hook/antigravity'
  )
}

it('reads Antigravity transcript off the event loop with zero sync fs calls and caches settled origin across tool bursts', async () => {
  const pre = await postAntigravity('PreInvocation', {
    conversationId: 'conv-root-1',
    lastUserInput: 'Fix Windows hook freeze',
    transcriptPath: rootTranscript
  })
  expect(pre.status).toBe(204)

  const opensAfterFirstPre = probe.asyncOpens.length
  for (let index = 0; index < 5; index += 1) {
    const preTool = await postAntigravity('PreToolUse', {
      conversationId: 'conv-root-1',
      transcriptPath: rootTranscript,
      toolCall: { name: 'read_file', args: { Path: `/tmp/file-${index}.ts` } }
    })
    expect(preTool.status).toBe(204)
    const postTool = await postAntigravity('PostToolUse', {
      conversationId: 'conv-root-1',
      transcriptPath: rootTranscript,
      toolCall: { name: 'read_file', args: { Path: `/tmp/file-${index}.ts` } }
    })
    expect(postTool.status).toBe(204)
  }
  // Rapid tool bursts reuse cached origin and turn prompt without reopening transcript_full.jsonl.
  expect(probe.asyncOpens.length).toBe(opensAfterFirstPre)

  // A second PreInvocation while the file is unchanged hits the (ino, size, mtimeMs) cache with zero opens.
  expect(
    (
      await postAntigravity('PreInvocation', {
        conversationId: 'conv-root-1',
        transcriptPath: rootTranscript
      })
    ).status
  ).toBe(204)
  expect(probe.asyncOpens.length).toBe(opensAfterFirstPre)

  // Appending tool output keeps the prior prompt; appending a new USER_INPUT updates it incrementally.
  appendFileSync(rootTranscript, `${JSON.stringify({ type: 'tool_result', content: 'ok' })}\n`)
  expect(
    (
      await postAntigravity('PreInvocation', {
        conversationId: 'conv-root-1',
        transcriptPath: rootTranscript
      })
    ).status
  ).toBe(204)
  expect(server.getStatusSnapshot().find((entry) => entry.paneKey === PANE)?.prompt).toBe(
    'Fix Windows hook freeze'
  )

  appendFileSync(
    rootTranscript,
    `${JSON.stringify({
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: '<USER_REQUEST>Follow-up prompt</USER_REQUEST>'
    })}\n`
  )
  expect(
    (
      await postAntigravity('PreInvocation', {
        conversationId: 'conv-root-1',
        transcriptPath: rootTranscript
      })
    ).status
  ).toBe(204)
  expect(server.getStatusSnapshot().find((entry) => entry.paneKey === PANE)?.prompt).toBe(
    'Follow-up prompt'
  )

  // Child conversation hook is dropped without sync reads or corrupting root status.
  const child = await postAntigravity('PreInvocation', {
    conversationId: 'conv-worker-1',
    transcriptPath: workerTranscript
  })
  expect(child.status).toBe(204)

  const stop = await postAntigravity('Stop', {
    conversationId: 'conv-root-1',
    transcriptPath: rootTranscript,
    fullyIdle: true,
    terminationReason: 'NO_TOOL_CALL'
  })
  expect(stop.status).toBe(204)

  await vi.waitFor(() => {
    const row = server.getStatusSnapshot().find((entry) => entry.paneKey === PANE)
    expect(row).toMatchObject({
      state: 'done',
      prompt: 'Follow-up prompt',
      lastAssistantMessage: 'Done fixing hooks.'
    })
    expect(row?.providerSession?.id).toBe('conv-root-1')
  })

  expect(probe.syncCalls).toEqual([])
})

it('preserves per-pane hook arrival order and keeps the event loop responsive while an async open is stalled', async () => {
  probe.holdNextAsyncOpen = true
  const prePromise = postAntigravity('PreInvocation', {
    conversationId: 'conv-root-order',
    lastUserInput: 'Fix Windows hook freeze',
    transcriptPath: rootTranscript
  })

  await vi.waitFor(() => expect(probe.heldOpens).toHaveLength(1))

  // While the slow open is stalled off-thread, event-loop turns continue immediately.
  let eventLoopTicks = 0
  for (let i = 0; i < 5; i += 1) {
    await new Promise<void>((resolve) =>
      setImmediate(() => {
        eventLoopTicks += 1
        resolve()
      })
    )
  }
  expect(eventLoopTicks).toBe(5)

  // A Stop arriving while PreInvocation is stalled must wait behind it so Stop stays final.
  const stopPromise = postAntigravity('Stop', {
    conversationId: 'conv-root-order',
    transcriptPath: rootTranscript,
    fullyIdle: true,
    terminationReason: 'NO_TOOL_CALL',
    last_assistant_message: 'Final answer.'
  })

  probe.heldOpens.shift()!()
  const [preRes, stopRes] = await Promise.all([prePromise, stopPromise])
  expect(preRes.status).toBe(204)
  expect(stopRes.status).toBe(204)

  const row = server.getStatusSnapshot().find((entry) => entry.paneKey === PANE)
  expect(row).toMatchObject({
    state: 'done',
    prompt: 'Fix Windows hook freeze',
    lastAssistantMessage: 'Final answer.'
  })
  expect(probe.syncCalls).toEqual([])
})

it('handles Antigravity hooks in RelayAgentHookServer without sync fs calls on transcript_full.jsonl', async () => {
  const forwarded: unknown[] = []
  const relay = new RelayAgentHookServer({
    endpointDir: join(root, 'relay-endpoint'),
    forward: (event) => forwarded.push(event)
  })
  await relay.start({ publishEndpoint: false })
  try {
    const coords = relay.getCoordinates()
    const postRelay = (hookEventName: string, payload: Record<string, unknown>) =>
      fetch(`http://127.0.0.1:${coords.port}/hook/antigravity`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Connection: 'close',
          'X-Orca-Agent-Hook-Token': coords.token
        },
        body: JSON.stringify(buildBody(payload, { hookEventName, env: 'remote' }))
      })

    expect(
      (
        await postRelay('PreInvocation', {
          conversationId: 'conv-relay-1',
          transcriptPath: rootTranscript
        })
      ).status
    ).toBe(204)
    expect(
      (
        await postRelay('Stop', {
          conversationId: 'conv-relay-1',
          transcriptPath: rootTranscript,
          fullyIdle: true,
          terminationReason: 'NO_TOOL_CALL'
        })
      ).status
    ).toBe(204)

    await vi.waitFor(() => {
      const done = forwarded.find(
        (entry) =>
          typeof entry === 'object' &&
          entry !== null &&
          'payload' in entry &&
          typeof entry.payload === 'object' &&
          entry.payload !== null &&
          'lastAssistantMessage' in entry.payload &&
          entry.payload.lastAssistantMessage === 'Done fixing hooks.'
      )
      expect(done).toBeDefined()
    })
    expect(probe.syncCalls).toEqual([])
  } finally {
    relay.stop()
  }
})

it('preserves Antigravity Stop reply preview on RelayAgentHookServer even when a newer row arrives immediately after Stop', async () => {
  const forwarded: AgentHookRelayEnvelope[] = []
  const relay = new RelayAgentHookServer({
    endpointDir: join(root, 'relay-endpoint-immediate'),
    forward: (event) => forwarded.push(event)
  })
  await relay.start({ publishEndpoint: false })
  try {
    const coords = relay.getCoordinates()
    const postRelay = (hookEventName: string, payload: Record<string, unknown>) =>
      fetch(`http://127.0.0.1:${coords.port}/hook/antigravity`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Connection: 'close',
          'X-Orca-Agent-Hook-Token': coords.token
        },
        body: JSON.stringify(buildBody(payload, { hookEventName, env: 'remote' }))
      })

    expect(
      (
        await postRelay('PreInvocation', {
          conversationId: 'conv-relay-fast',
          transcriptPath: rootTranscript
        })
      ).status
    ).toBe(204)
    expect(
      (
        await postRelay('Stop', {
          conversationId: 'conv-relay-fast',
          transcriptPath: rootTranscript,
          fullyIdle: true,
          terminationReason: 'NO_TOOL_CALL'
        })
      ).status
    ).toBe(204)
    // A newer turn arriving immediately must not have caused the already-forwarded Stop row to drop its reply preview.
    expect(
      (
        await postRelay('PreInvocation', {
          conversationId: 'conv-relay-fast',
          lastUserInput: 'Next turn',
          transcriptPath: rootTranscript
        })
      ).status
    ).toBe(204)

    const doneEvents = forwarded.filter((entry) => entry.payload?.state === 'done')
    expect(doneEvents).toHaveLength(1)
    expect(doneEvents[0]?.payload?.lastAssistantMessage).toBe('Done fixing hooks.')
    expect(probe.syncCalls).toEqual([])
  } finally {
    relay.stop()
  }
})

it('attaches late-flushed Antigravity Stop reply on RelayAgentHookServer even after a same-Stop restatement', async () => {
  const lateTranscript = join(transcriptsDir, 'late_reply_transcript_full.jsonl')
  writeFileSync(
    lateTranscript,
    `${JSON.stringify({
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: '<USER_REQUEST>Late flush prompt</USER_REQUEST>'
    })}\n`
  )
  let resolveRootEvidence!: (verdict: 'root') => void
  const rootEvidencePromise = new Promise<'root'>((resolve) => {
    resolveRootEvidence = resolve
  })
  const forwarded: AgentHookRelayEnvelope[] = []
  let armedReplyHold = false
  const relay = new RelayAgentHookServer({
    endpointDir: join(root, 'relay-endpoint-late'),
    forward: (event) => {
      forwarded.push(event)
      if (
        !armedReplyHold &&
        event.payload.state === 'done' &&
        !event.payload.lastAssistantMessage
      ) {
        armedReplyHold = true
        // Pause antigravityReplyRead's first open deterministically until root evidence restates the row.
        probe.holdNextAsyncOpen = true
      }
    },
    readHookRootEvidence: () => rootEvidencePromise.then((verdict) => ({ verdict }))
  })
  await relay.start({ publishEndpoint: false })
  try {
    const coords = relay.getCoordinates()
    const agentProcess = JSON.stringify({
      pid: 4242,
      platform: process.platform,
      startTime: 'birth-4242'
    })
    const postRelay = (hookEventName: string, payload: Record<string, unknown>) =>
      fetch(`http://127.0.0.1:${coords.port}/hook/antigravity`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Connection: 'close',
          'X-Orca-Agent-Hook-Token': coords.token
        },
        body: JSON.stringify(buildBody(payload, { hookEventName, env: 'remote', agentProcess }))
      })

    expect(
      (
        await postRelay('PreInvocation', {
          conversationId: 'conv-relay-late',
          transcriptPath: lateTranscript
        })
      ).status
    ).toBe(204)
    expect(
      (
        await postRelay('Stop', {
          conversationId: 'conv-relay-late',
          transcriptPath: lateTranscript,
          fullyIdle: true,
          terminationReason: 'NO_TOOL_CALL'
        })
      ).status
    ).toBe(204)

    // Wait for antigravityReplyRead's first open, then restate the cached Stop row and flush the reply before releasing it.
    await vi.waitFor(() => expect(probe.heldOpens).toHaveLength(1))
    const forwardedBeforeRestate = forwarded.length
    resolveRootEvidence('root')
    await vi.waitFor(() => expect(forwarded.length).toBeGreaterThan(forwardedBeforeRestate))
    appendFileSync(
      lateTranscript,
      `${JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Flushed after restate.' }] }
      })}\n`
    )
    probe.heldOpens.shift()!()

    await vi.waitFor(() => {
      const doneWithReply = forwarded.find(
        (entry) =>
          entry.payload?.state === 'done' &&
          entry.payload.lastAssistantMessage === 'Flushed after restate.'
      )
      expect(doneWithReply).toBeDefined()
      expect(doneWithReply?.turnEndDisposition).toBe('identified')
    })
    expect(probe.syncCalls).toEqual([])
  } finally {
    relay.stop()
  }
})

it('drains queued per-pane Antigravity hooks without N*timeout growth when the first open hangs', async () => {
  const { AntigravityHookTranscriptPrefetcher } =
    await import('../../../../../../shared/agent-hook-listener/providers/antigravity/antigravity-hook-transcript-prefetch')
  const { createHookListenerState } =
    await import('../../../../../../shared/agent-hook-listener/listener-state')

  const hungTranscript = join(transcriptsDir, 'hung_fifo_transcript_full.jsonl')
  writeFileSync(
    hungTranscript,
    `${JSON.stringify({
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: '<USER_REQUEST>Hung FIFO</USER_REQUEST>'
    })}\n`
  )
  probe.holdNextAsyncOpen = true
  const state = createHookListenerState()
  const prefetcher = new AntigravityHookTranscriptPrefetcher({ maxWaitMs: 60 })
  const order: string[] = []
  const runHook = async (name: string) => {
    const scope = await prefetcher.prefetch(
      state,
      buildBody(
        { conversationId: 'conv-fifo', transcriptPath: hungTranscript },
        { hookEventName: name }
      )
    )
    order.push(name)
    scope.release()
  }

  const p1 = runHook('PreInvocation')
  await vi.waitFor(() => expect(probe.heldOpens).toHaveLength(1))
  const p2 = runHook('PreToolUse')
  const p3 = runHook('PostToolUse')
  const p4 = runHook('Stop')
  await Promise.all([p1, p2, p3, p4])

  // All 4 hooks drain in arrival order after the first timeout without opening hungTranscript again.
  expect(order).toEqual(['PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop'])
  expect(probe.asyncOpens.filter((opened) => opened === hungTranscript)).toHaveLength(1)
})

it('replays spooled Antigravity hooks on AgentHookServer without sync fs calls on transcript_full.jsonl', async () => {
  const endpointFile = server.buildPtyEnv().ORCA_AGENT_HOOK_ENDPOINT
  expect(endpointFile).toBeTruthy()
  const endpointDir = dirname(endpointFile!)
  server.stop()

  const spoolDir = join(endpointDir, 'spool')
  mkdirSync(spoolDir, { recursive: true })
  const receivedAt = recentTs()
  writeFileSync(
    join(spoolDir, 'pane-antigravity.jsonl'),
    `${[
      JSON.stringify({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'antigravity',
        env: 'production',
        receivedAt,
        payload: {
          hook_event_name: 'PreInvocation',
          conversationId: 'conv-spool-1',
          transcriptPath: rootTranscript
        }
      }),
      JSON.stringify({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'antigravity',
        env: 'production',
        receivedAt: receivedAt + 1000,
        payload: {
          hook_event_name: 'Stop',
          conversationId: 'conv-spool-1',
          transcriptPath: rootTranscript,
          fullyIdle: true,
          terminationReason: 'NO_TOOL_CALL'
        }
      })
    ].join('\n')}\n`
  )

  probe.syncCalls.length = 0
  await server.start({ env: 'production', userDataPath: join(root, 'orca') })

  await vi.waitFor(() => {
    const row = server.getStatusSnapshot().find((entry) => entry.paneKey === PANE)
    expect(row).toMatchObject({
      state: 'done',
      prompt: 'Fix Windows hook freeze',
      lastAssistantMessage: 'Done fixing hooks.'
    })
  })
  expect(probe.syncCalls).toEqual([])
})

function createPresenceSession(conversationId: string, prompt: string) {
  const dir = join(transcriptsDir, 'agy-btw-session')
  const transcriptPath = join(
    dir,
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  )
  const lock = join(dir, 'presence', `${conversationId}.lock`)
  mkdirSync(dirname(transcriptPath), { recursive: true })
  mkdirSync(dirname(lock), { recursive: true })
  writeFileSync(
    transcriptPath,
    `${JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>${prompt}</USER_REQUEST>` })}\n`
  )
  return { payload: { conversationId, transcriptPath }, lock }
}

function createPresenceSessions() {
  const main = createPresenceSession('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Fix the flaky build')
  const side = createPresenceSession('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Quick side question')
  writeFileSync(main.lock, '')
  return { main: main.payload, side: side.payload }
}

it('relay still ignores /btw Stop after root omits transcript path without sync fs', async () => {
  const { main, side } = createPresenceSessions()
  const previous = createPresenceSession('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Previous session')
  writeFileSync(previous.lock, '')
  const forwarded: AgentHookRelayEnvelope[] = []
  const relay = new RelayAgentHookServer({
    endpointDir: join(root, 'relay-endpoint'),
    forward: (event) => forwarded.push(event),
    readHookRootEvidence: async () => ({ verdict: 'root' })
  })
  await relay.start({ publishEndpoint: false })
  try {
    const { port, token } = relay.getCoordinates()
    const agentProcess = JSON.stringify({ platform: 'linux', pid: 4242, startTime: 'birth-4242' })
    const post = async (hookEventName: string, payload: Record<string, unknown>) => {
      const response = await fetch(`http://127.0.0.1:${port}/hook/antigravity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Orca-Agent-Hook-Token': token },
        body: JSON.stringify(buildBody(payload, { hookEventName, env: 'remote', agentProcess }))
      })
      expect(response.status).toBe(204)
    }
    await post('PreInvocation', previous.payload)
    await post('PreInvocation', main)
    await post('PostInvocation', { conversationId: main.conversationId })
    expect(forwarded.at(-1)?.payload.state).toBe('working')
    const mainEvents = forwarded.length
    await post('PreInvocation', side)
    await post('Stop', { ...side, fullyIdle: true, last_assistant_message: 'Side reply' })
    expect(forwarded).toHaveLength(mainEvents)
    expect(probe.syncCalls).toEqual([])
  } finally {
    relay.stop()
  }
})

it('ignores side PostInvocation and an ended root lock without sync fs', async () => {
  const { main, side } = createPresenceSessions()
  const paneRow = () => server.getStatusSnapshot().find((entry) => entry.paneKey === PANE)

  // A side conversation's PostInvocation must not mark the root as waiting on a subagent.
  await postAntigravity('PreInvocation', main)
  await postAntigravity('PostInvocation', side)
  await postAntigravity('Stop', { ...main, fullyIdle: false })
  expect(paneRow()?.state).toBe('working')
  expect(paneRow()?.mainAgent).toBeUndefined()

  // An ended root's lock file does not block a new conversation without process identity.
  server.reconcileEndedProcessForPaneKeys([PANE], {
    preserveResumeIdentity: true,
    endedPresence: { agent: 'antigravity', ended: true }
  })
  await postAntigravity('PreInvocation', { ...side, lastUserInput: 'New task' })
  expect(paneRow()).toMatchObject({
    state: 'working',
    providerSession: { id: side.conversationId }
  })
  expect(probe.syncCalls).toEqual([])
})
