import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsModule from 'node:fs'
import type * as FsPromisesModule from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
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
