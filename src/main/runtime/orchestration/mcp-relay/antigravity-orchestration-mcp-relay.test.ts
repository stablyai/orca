import { Server, request as httpRequest } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import {
  createSessionCallerHarness,
  orchestrationRequest,
  sessionRecord,
  type SessionCallerHarness
} from '../../rpc/orchestration/callers/session.test-fixture'
import {
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../terminal-authority/structured-sessions/structured-worker-identity'
import { structuredChatActiveDispatch } from '../terminal-authority/structured-sessions/structured-worker-custody'
import { AntigravityOrchestrationMcpRelay } from './antigravity-orchestration-mcp-relay'
import { createAntigravityOrchestrationMcpResolver } from './antigravity-orchestration-mcp-resolver'
import type { AntigravityOrchestrationMcpGrant } from './antigravity-orchestration-mcp-contract'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => hostRef.current,
  onStructuredAgentSessionHostChanged: () => () => {}
}))

const COORD = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const WORKER_A = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const WORKER_B = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
const BOT_A = testOrcaSessionId('44444444-4444-4444-8444-444444444444')
const BOT_B = testOrcaSessionId('55555555-5555-4555-8555-555555555555')

function postMcp(
  grant: AntigravityOrchestrationMcpGrant,
  body: unknown,
  overrides: { auth?: string | null; origin?: string; host?: string; path?: string } = {}
): Promise<{ status: number; json: Record<string, unknown> }> {
  const url = new URL(grant.server.url)
  const tokenHeader = grant.server.headers.find((h) => h.name === 'Authorization')?.value
  const payload = JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port: Number(url.port),
        path: overrides.path ?? url.pathname,
        method: 'POST',
        headers: {
          host: overrides.host ?? url.host,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          ...(overrides.auth === null
            ? {}
            : { authorization: overrides.auth ?? tokenHeader ?? '' }),
          ...(overrides.origin !== undefined ? { origin: overrides.origin } : {})
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test asserts JSON response shape.
          const json = (text ? JSON.parse(text) : {}) as Record<string, unknown>
          resolve({ status: res.statusCode ?? 0, json })
        })
      }
    )
    req.on('error', reject)
    req.write(payload)
    req.end()
  })
}

async function callTool(
  grant: AntigravityOrchestrationMcpGrant,
  name: string,
  args: Record<string, unknown>
): Promise<{ isError: boolean; data: Record<string, unknown> }> {
  const { status, json } = await postMcp(grant, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args }
  })
  expect(status).toBe(200)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MCP tool response shape.
  const result = json.result as { content: [{ text: string }]; isError?: boolean }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: relay encodes JSON payload in text content.
  return { isError: result.isError === true, data: JSON.parse(result.content[0].text) }
}

function probeLoopbackPort(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: '/health',
        method: 'GET'
      },
      (res) => {
        res.resume()
        res.on('end', resolve)
      }
    )
    req.on('error', reject)
    req.end()
  })
}

function readBoundPort(server: Server): number {
  const address = server.address()
  return address && typeof address === 'object' ? address.port : 0
}

async function waitForServerClose(getServer: () => Server | null): Promise<void> {
  await vi.waitFor(() => {
    expect(getServer()?.listening).toBe(false)
  })
}

function readListedTools(
  json: Record<string, unknown>
): { name: string; readOnlyHint?: boolean }[] {
  const result = json.result
  if (typeof result !== 'object' || result === null || !('tools' in result)) {
    return []
  }
  const { tools } = result
  if (!Array.isArray(tools)) {
    return []
  }
  return tools.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || !('name' in entry)) {
      return []
    }
    const { name } = entry
    if (typeof name !== 'string') {
      return []
    }
    const annotations = 'annotations' in entry ? entry.annotations : undefined
    const readOnlyHint =
      typeof annotations === 'object' &&
      annotations !== null &&
      'readOnlyHint' in annotations &&
      typeof annotations.readOnlyHint === 'boolean'
        ? annotations.readOnlyHint
        : undefined
    return [{ name, ...(readOnlyHint !== undefined ? { readOnlyHint } : {}) }]
  })
}

describe('AntigravityOrchestrationMcpRelay', () => {
  let harness: SessionCallerHarness
  let relay: AntigravityOrchestrationMcpRelay
  let taskAId: string
  let dispatchAId: string
  let taskBId: string
  let dispatchBId: string

  beforeEach(() => {
    harness = createSessionCallerHarness(hostRef)
    for (const id of [COORD, WORKER_A, WORKER_B, BOT_A, BOT_B]) {
      harness.records.set(id, sessionRecord(id))
    }
    relay = new AntigravityOrchestrationMcpRelay(harness.runtime, harness.dispatcher)
    const run = harness.db.runs.createRun({
      objective: 'MCP relay test',
      coordinatorHandle: formatOrcaSessionAddress(COORD),
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: COORD
    })
    const makeWorker = (
      sessionId: typeof WORKER_A,
      handle: string,
      paneKey: string,
      spec: string
    ) => {
      const processIncarnation = structuredWorkerProcessIncarnation(sessionId)
      structuredWorkerIdentities.register({
        handle,
        sessionId,
        agent: 'antigravity',
        paneKey,
        processIncarnation,
        worktreeId: 'repo_1::/work',
        hostScope: { kind: 'local', hostId: 'local' }
      })
      const started = harness.db.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'session', orcaSessionId: COORD },
        maxDepth: 2,
        taskSpec: spec,
        taskRunId: run.id,
        startOptions: { agent: 'antigravity' },
        runtimeEpoch: 'epoch_1'
      })
      harness.db.workerAuthority.prepareStartingWorkerAuthority({
        dispatchId: started.dispatch.id,
        handle,
        paneKey,
        processIncarnation,
        worktreeId: 'repo_1::/work',
        effects: [],
        setupState: 'not_applicable',
        terminalOwnership: 'created'
      })
      harness.db.workerDispatches.markWorkerDispatchReady(started.dispatch.id)
      return { taskId: started.task.id, dispatchId: started.dispatch.id }
    }
    ;({ taskId: taskAId, dispatchId: dispatchAId } = makeWorker(
      WORKER_A,
      'structworker_aaa',
      'tab_a:leaf_a',
      'Worker A task'
    ))
    ;({ taskId: taskBId, dispatchId: dispatchBId } = makeWorker(
      WORKER_B,
      'structworker_bbb',
      'tab_b:leaf_b',
      'Worker B task'
    ))
  })

  afterEach(() => {
    relay.close()
    structuredWorkerIdentities.clear()
    harness.close()
  })

  it('enforces Bearer token, Host, Origin, and revocation checks on loopback HTTP', async () => {
    const grant = await relay.grantForSession(WORKER_A, 'worker')
    expect(
      (await postMcp(grant, { jsonrpc: '2.0', id: 1, method: 'ping' }, { auth: null })).status
    ).toBe(401)
    expect(
      (await postMcp(grant, { jsonrpc: '2.0', id: 1, method: 'ping' }, { auth: 'Bearer bad' }))
        .status
    ).toBe(401)
    expect(
      (
        await postMcp(
          grant,
          { jsonrpc: '2.0', id: 1, method: 'ping' },
          { origin: 'https://evil.example' }
        )
      ).status
    ).toBe(403)
    expect(
      (await postMcp(grant, { jsonrpc: '2.0', id: 1, method: 'ping' }, { host: 'evil.example:80' }))
        .status
    ).toBe(403)
    expect((await postMcp(grant, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200)
    grant.release()
    expect((await postMcp(grant, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401)
  })

  it('runs the worker lifecycle, protects duplicate worker_done, and rejects unrelated dispatches', async () => {
    const workerA = await relay.grantForSession(WORKER_A, 'worker')
    const listed = await postMcp(workerA, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const toolDefs = readListedTools(listed.json)
    const tools = toolDefs.map((t) => t.name)
    expect(tools).toContain('orca_worker_done')
    expect(tools).not.toContain('orca_bot_send_message')
    expect(toolDefs.find((t) => t.name === 'orca_worker_brief')?.readOnlyHint).toBe(true)
    expect(toolDefs.find((t) => t.name === 'orca_worker_check')?.readOnlyHint).toBe(false)

    // Missing dispatchId must be rejected for ask and progress.
    expect((await callTool(workerA, 'orca_worker_ask', { question: 'No dispatch?' })).isError).toBe(
      true
    )
    expect((await callTool(workerA, 'orca_worker_progress', { note: 'No dispatch' })).isError).toBe(
      true
    )

    // Reject unrelated dispatch B across every worker tool without side effects.
    for (const [tool, args] of [
      [
        'orca_worker_done',
        { dispatchId: dispatchBId, taskId: taskBId, subject: 'x', body: 'y', outcome: 'succeeded' }
      ],
      [
        'orca_worker_escalate',
        { dispatchId: dispatchBId, taskId: taskBId, subject: 'x', body: 'y' }
      ],
      ['orca_worker_ask', { dispatchId: dispatchBId, question: 'Can I hijack?' }],
      ['orca_worker_progress', { dispatchId: dispatchBId, note: 'spoofed' }],
      ['orca_worker_check', { dispatchId: dispatchBId, peek: true }],
      ['orca_worker_brief', { dispatchId: dispatchBId }],
      ['orca_bot_send_message', { to: formatOrcaSessionAddress(BOT_B), subject: 'x', body: 'y' }]
    ] as const) {
      const denied = await callTool(workerA, tool, args)
      expect(denied.isError, tool).toBe(true)
    }
    expect(harness.db.dispatches.getDispatchContextById(dispatchBId)?.status).toBe('dispatched')

    const brief = await callTool(workerA, 'orca_worker_brief', { dispatchId: dispatchAId })
    expect(brief.isError).toBe(false)
    expect(brief.data.dispatchId).toBe(dispatchAId)

    const progress = await callTool(workerA, 'orca_worker_progress', {
      dispatchId: dispatchAId,
      note: 'Halfway done'
    })
    expect(progress.isError).toBe(false)
    expect(progress.data.progressNote).toBe('Halfway done')

    const asked = await callTool(workerA, 'orca_worker_ask', {
      dispatchId: dispatchAId,
      question: 'Ship with fallback?'
    })
    expect(asked.isError).toBe(false)
    const questionId = String(asked.data.messageId)
    expect(questionId).toMatch(/^msg_/)

    const coordReply = await harness.dispatch(
      orchestrationRequest(
        'orchestration.reply',
        {
          id: questionId,
          body: 'Yes, keep the fallback.',
          from: formatOrcaSessionAddress(COORD)
        },
        { sessionId: COORD }
      )
    )
    expect(coordReply.ok).toBe(true)

    const unreadAfterReply = await callTool(workerA, 'orca_worker_check', {
      dispatchId: dispatchAId,
      unread: true
    })
    expect(unreadAfterReply.isError).toBe(false)
    expect(JSON.stringify(unreadAfterReply.data)).toContain('Yes, keep the fallback.')

    const escalated = await callTool(workerA, 'orca_worker_escalate', {
      dispatchId: dispatchAId,
      taskId: taskAId,
      subject: 'Blocked: token',
      body: 'Line 1\nLine 2 with $HOME and `ticks`'
    })
    expect(escalated.isError).toBe(false)

    const checked = await callTool(workerA, 'orca_worker_check', {
      dispatchId: dispatchAId,
      peek: true
    })
    expect(checked.isError).toBe(false)

    const done = await callTool(workerA, 'orca_worker_done', {
      dispatchId: dispatchAId,
      taskId: taskAId,
      subject: 'Done',
      body: 'Line 1.\nLine 2.\nNothing left.',
      outcome: 'succeeded'
    })
    expect(done.isError).toBe(false)
    expect(harness.db.dispatches.getDispatchContextById(dispatchAId)?.status).toBe('completed')

    const duplicate = await callTool(workerA, 'orca_worker_done', {
      dispatchId: dispatchAId,
      taskId: taskAId,
      subject: 'Done again',
      body: 'Duplicate summary.',
      outcome: 'succeeded'
    })
    expect(harness.db.dispatches.getDispatchContextById(dispatchAId)?.status).toBe('completed')
    const dupLifecycle = duplicate.data.lifecycle
    const dupAction =
      typeof dupLifecycle === 'object' && dupLifecycle !== null && 'action' in dupLifecycle
        ? dupLifecycle.action
        : undefined
    expect(dupAction).not.toBe('completed')
  })

  it('supports standalone bot routine mail and rejects worker tools, remote targets, and lifecycle types', async () => {
    const botA = await relay.grantForSession(BOT_A, 'bot')
    const botListed = await postMcp(botA, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const botToolDefs = readListedTools(botListed.json)
    expect(botToolDefs.find((t) => t.name === 'orca_bot_check_messages')?.readOnlyHint).toBe(false)
    const sent = await callTool(botA, 'orca_bot_send_message', {
      to: formatOrcaSessionAddress(BOT_B),
      type: 'question',
      subject: 'Status check',
      body: "Multiline body\nwith apostrophes ' and $VARS"
    })
    expect(sent.isError).toBe(false)
    const sentMsg = sent.data.message
    const msgId =
      typeof sentMsg === 'object' &&
      sentMsg !== null &&
      'id' in sentMsg &&
      typeof sentMsg.id === 'string'
        ? sentMsg.id
        : ''
    expect(msgId).toMatch(/^msg_/)

    const botB = await relay.grantForSession(BOT_B, 'bot')
    const replied = await callTool(botB, 'orca_bot_reply_message', {
      id: msgId,
      body: 'All good\non line two.'
    })
    expect(replied.isError).toBe(false)

    for (const [tool, args] of [
      [
        'orca_worker_done',
        { dispatchId: dispatchAId, taskId: taskAId, subject: 'x', body: 'y', outcome: 'succeeded' }
      ],
      ['orca_bot_send_message', { to: '@all', subject: 'x', body: 'y' }],
      [
        'orca_bot_send_message',
        { to: formatOrcaSessionAddress(BOT_B), type: 'worker_done', subject: 'x', body: 'y' }
      ],
      [
        'orca_bot_send_message',
        { to: formatOrcaSessionAddress(BOT_B), subject: 'x', body: 'y', on: 'remote-box' }
      ],
      [
        'orca_bot_send_message',
        { to: formatOrcaSessionAddress(BOT_B), subject: 'x', body: 'y', files: ['/etc/passwd'] }
      ],
      ['orca_bot_reply_message', { id: msgId, body: 'hi', bodyFile: '/etc/passwd' }]
    ] as const) {
      const denied = await callTool(botA, tool, args)
      expect(denied.isError, tool).toBe(true)
    }
  })

  it('fences superseded dispatches on successor ask/progress and revokes grants mid-body and on dispose', async () => {
    const workerA = await relay.grantForSession(WORKER_A, 'worker')
    const firstDone = await callTool(workerA, 'orca_worker_done', {
      dispatchId: dispatchAId,
      taskId: taskAId,
      subject: 'First done',
      body: 'Finished first.',
      outcome: 'succeeded'
    })
    expect(firstDone.isError).toBe(false)
    expect(harness.db.dispatches.getDispatchContextById(dispatchAId)?.status).toBe('completed')

    const runId = harness.db.dispatches.getDispatchContextById(dispatchAId)!.run_id
    const processIncarnation = structuredWorkerProcessIncarnation(WORKER_A)
    const successor = harness.db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: COORD },
      maxDepth: 2,
      taskSpec: 'Worker A successor task',
      taskRunId: runId,
      startOptions: { agent: 'antigravity' },
      runtimeEpoch: 'epoch_1'
    })
    harness.db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: successor.dispatch.id,
      handle: 'structworker_aaa',
      paneKey: 'tab_a:leaf_a',
      processIncarnation,
      worktreeId: 'repo_1::/work',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })
    harness.db.workerDispatches.markWorkerDispatchReady(successor.dispatch.id)

    // Stale dispatch A1 must be rejected for both ask and progress without mutating successor A2.
    expect(
      (
        await callTool(workerA, 'orca_worker_ask', {
          dispatchId: dispatchAId,
          question: 'Stale dispatch ask?'
        })
      ).isError
    ).toBe(true)
    expect(
      (
        await callTool(workerA, 'orca_worker_progress', {
          dispatchId: dispatchAId,
          note: 'Stale note'
        })
      ).isError
    ).toBe(true)
    expect(harness.db.dispatches.getDispatchContextById(successor.dispatch.id)?.progress_note).toBe(
      null
    )

    // Active successor A2 succeeds for both ask and progress.
    expect(
      (
        await callTool(workerA, 'orca_worker_progress', {
          dispatchId: successor.dispatch.id,
          note: 'Successor note'
        })
      ).isError
    ).toBe(false)
    expect(harness.db.dispatches.getDispatchContextById(successor.dispatch.id)?.progress_note).toBe(
      'Successor note'
    )
    expect(
      (
        await callTool(workerA, 'orca_worker_ask', {
          dispatchId: successor.dispatch.id,
          question: 'Successor question?'
        })
      ).isError
    ).toBe(false)

    // Revoking grant while request body streams must return 401 with zero side effects.
    const url = new URL(workerA.server.url)
    const tokenHeader = workerA.server.headers.find((h) => h.name === 'Authorization')?.value ?? ''
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: {
        name: 'orca_worker_progress',
        arguments: { dispatchId: successor.dispatch.id, note: 'After revoke' }
      }
    })
    const midpoint = Math.floor(payload.length / 2)
    const statusAfterMidBodyRevoke = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: Number(url.port),
          path: url.pathname,
          method: 'POST',
          headers: {
            host: url.host,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(payload),
            authorization: tokenHeader
          }
        },
        (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode ?? 0))
        }
      )
      req.on('error', reject)
      req.write(payload.slice(0, midpoint))
      setTimeout(() => {
        workerA.release()
        req.end(payload.slice(midpoint))
      }, 20)
    })
    expect(statusAfterMidBodyRevoke).toBe(401)
    expect(harness.db.dispatches.getDispatchContextById(successor.dispatch.id)?.progress_note).toBe(
      'Successor note'
    )
  })

  it('resolves worker, bot, plain user, non-antigravity, and fail-closed error cases', async () => {
    const botHomeWs = 'folder:bot-home-1'
    const resolver = createAntigravityOrchestrationMcpResolver({
      runtime: harness.runtime,
      getExistingOrchestrationDb: () => harness.db,
      hasActiveDispatch: (sessionId) =>
        structuredChatActiveDispatch(harness.db, sessionId) !== null,
      isBotHome: (workspaceId) => workspaceId === botHomeWs
    })

    const workerGrant = await resolver.resolve({
      ...sessionRecord(WORKER_A),
      provider: 'antigravity'
    })
    expect(workerGrant?.role).toBe('worker')
    workerGrant?.release()

    const botGrant = await resolver.resolve({
      ...sessionRecord(BOT_A, { location: { workspaceId: botHomeWs } }),
      provider: 'antigravity'
    })
    expect(botGrant?.role).toBe('bot')
    expect((await postMcp(botGrant!, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200)

    const plainGrant = await resolver.resolve({
      ...sessionRecord(BOT_B),
      provider: 'antigravity'
    })
    expect(plainGrant).toBeNull()

    const otherProviderGrant = await resolver.resolve({
      ...sessionRecord(WORKER_A),
      provider: 'claude'
    })
    expect(otherProviderGrant).toBeNull()

    resolver.dispose()
    await expect(postMcp(botGrant!, { jsonrpc: '2.0', id: 1, method: 'ping' })).rejects.toThrow()
    expect(
      await resolver.resolve({
        ...sessionRecord(BOT_A, { location: { workspaceId: botHomeWs } }),
        provider: 'antigravity'
      })
    ).toBeNull()

    const brokenResolver = createAntigravityOrchestrationMcpResolver({
      runtime: harness.runtime,
      getExistingOrchestrationDb: () => {
        const proxy = new Proxy(harness.db, {
          get(target, prop, receiver) {
            if (prop === 'dispatchLookup') {
              throw new Error('db lookup boom')
            }
            return Reflect.get(target, prop, receiver)
          }
        })
        return proxy
      },
      hasActiveDispatch: () => false,
      isBotHome: (workspaceId) => workspaceId === botHomeWs
    })
    // Ensure a bot-home session whose worker ownership check throws fails closed (no bot grant).
    const failedGrant = await brokenResolver.resolve({
      ...sessionRecord(BOT_A, { location: { workspaceId: botHomeWs } }),
      provider: 'antigravity'
    })
    expect(failedGrant).toBeNull()
    brokenResolver.dispose()
  })

  it('closes the listener and yields no usable grant when disposed before listen completes', async () => {
    const origListen = Server.prototype.listen

    // Case A: resolver disposed after OS bind starts, before the listen callback executes.
    let serverA: Server | null = null
    const setServerA = (server: Server): void => {
      serverA = server
    }
    let portA = 0
    let markBindReady!: () => void
    const bindReady = new Promise<void>((resolve) => {
      markBindReady = resolve
    })
    let releaseCallbackA!: () => void
    const callbackGateA = new Promise<void>((resolve) => {
      releaseCallbackA = resolve
    })
    let markCallbackDoneA!: () => void
    const callbackDoneA = new Promise<void>((resolve) => {
      markCallbackDoneA = resolve
    })
    const spyA = vi.spyOn(Server.prototype, 'listen').mockImplementation(function (
      this: Server,
      ...args: unknown[]
    ) {
      setServerA(this)
      const callback = args.find((arg): arg is () => void => typeof arg === 'function')
      return Reflect.apply(origListen, this, [
        0,
        '127.0.0.1',
        () => {
          portA = readBoundPort(this)
          markBindReady()
          void callbackGateA.then(() => {
            callback?.()
            markCallbackDoneA()
          })
        }
      ])
    })

    const resolver = createAntigravityOrchestrationMcpResolver({
      runtime: harness.runtime,
      getExistingOrchestrationDb: () => harness.db,
      hasActiveDispatch: (sessionId) =>
        structuredChatActiveDispatch(harness.db, sessionId) !== null,
      isBotHome: undefined
    })

    try {
      const resolvePromise = resolver.resolve({
        ...sessionRecord(WORKER_A),
        provider: 'antigravity'
      })
      await bindReady
      resolver.dispose()
      expect(await resolvePromise).toBeNull()
      releaseCallbackA()
      await callbackDoneA
      await waitForServerClose(() => serverA)

      expect(portA).toBeGreaterThan(0)
      await expect(probeLoopbackPort(portA)).rejects.toThrow()
      expect(
        await resolver.resolve({
          ...sessionRecord(WORKER_A),
          provider: 'antigravity'
        })
      ).toBeNull()
    } finally {
      releaseCallbackA()
      spyA.mockRestore()
      resolver.dispose()
    }

    // Case B: relay closed before OS bind finishes, and bind completes afterward.
    let serverB: Server | null = null
    const setServerB = (server: Server): void => {
      serverB = server
    }
    let portB = 0
    let markListenInvoked!: () => void
    const listenInvoked = new Promise<void>((resolve) => {
      markListenInvoked = resolve
    })
    let startBind!: () => void
    const startBindGate = new Promise<void>((resolve) => {
      startBind = resolve
    })
    let markLateBound!: () => void
    const lateBound = new Promise<void>((resolve) => {
      markLateBound = resolve
    })
    const spyB = vi.spyOn(Server.prototype, 'listen').mockImplementation(function (
      this: Server,
      ...args: unknown[]
    ) {
      setServerB(this)
      const callback = args.find((arg): arg is () => void => typeof arg === 'function')
      markListenInvoked()
      void startBindGate.then(() => {
        Reflect.apply(origListen, this, [
          0,
          '127.0.0.1',
          () => {
            portB = readBoundPort(this)
            callback?.()
            markLateBound()
          }
        ])
      })
      return this
    })

    const pendingRelay = new AntigravityOrchestrationMcpRelay(harness.runtime, harness.dispatcher)
    try {
      const grantPromise = pendingRelay.grantForSession(WORKER_A, 'worker')
      await listenInvoked
      pendingRelay.close()
      await expect(grantPromise).rejects.toThrow(/closed/i)
      startBind()
      await lateBound
      await waitForServerClose(() => serverB)

      expect(portB).toBeGreaterThan(0)
      await expect(probeLoopbackPort(portB)).rejects.toThrow()
      await expect(pendingRelay.grantForSession(WORKER_A, 'worker')).rejects.toThrow(/closed/i)
    } finally {
      startBind()
      spyB.mockRestore()
      pendingRelay.close()
    }
  })
})
