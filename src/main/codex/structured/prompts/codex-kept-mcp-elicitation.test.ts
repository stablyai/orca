import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../../../daemon/transport/client/daemon-client-listener-registry'
import type { ProviderRelayInfo } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers,
  CodexAppServerServerRequest
} from '../../app-server/codex-app-server-connection-types'
import { codexConnectionRelay } from '../../app-server/codex-app-server-relay'
import {
  codexSharedLeaseRelayView,
  type CodexSharedLeaseHost
} from '../../app-server/shared-servers/codex-shared-lease-host'
import { CodexSharedServerKeep } from '../../app-server/shared-servers/codex-shared-server-keep'
import type { CodexSharedServerLease } from '../../app-server/shared-servers/codex-shared-server-lease'
import { CodexStructuredSessionAdapter } from '../session-lifecycle/codex-structured-session-adapter'
import { CODEX_STRUCTURED_AGENT } from '../launch/codex-structured-agent-definition'
import { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { attachFingerprintFields } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  installProviderRelayRoute,
  registerPooledProviderRelayChat,
  registerReattachableProviderRelayAgent
} from '../../../provider-relay/app-provider-relays'
import {
  forgetListedProviderRelayChat,
  noteProviderRelayReattachedFromLastRun
} from '../../../provider-relay/provider-relay-launch-inventory'
import { noteProviderRelayRunPlacement } from '../../../provider-relay/provider-relay-run-placements'
import { createStructuredAgentSessionOwnerProbe } from '../../../runtime/agent-session/ownership/structured-agent-session-owner-probe'
import * as runtimeAttribution from '../../../runtime/agent-session/records/agent-session-runtime-attribution'
import { SqlAgentSessionJournal } from '../../../native-chat/agent-session-journal/journal-sql-store'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { CODEX_MCP_ELICITATION_METHOD, CodexPromptRegistry } from './codex-prompt-registry'
import { codexPromptIdentity } from './codex-structured-prompt-items'

const THREAD = 'thread-kept-mcp-1'
const TURN = 'turn-kept-mcp-1'

type PendingReply = { id: number | string; result: unknown }

type FakeCodexServer = {
  relayId: string | undefined
  pending: CodexAppServerServerRequest[]
  replies: PendingReply[]
  prepareNextConnect: () => void
  waitForReleased: () => Promise<void>
  connect: (
    handlers: CodexAppServerConnectionHandlers,
    reattached: boolean
  ) => Promise<CodexAppServerConnection>
}

function createFakeCodexServer(options: {
  relayId?: string
  elicitation: CodexAppServerServerRequest
  emitOnTurnStart?: boolean
}): FakeCodexServer {
  const replies: PendingReply[] = []
  let activeHandlers: CodexAppServerConnectionHandlers = {}
  let resolveReleased: (() => void) | null = null
  let releasedPromise: Promise<void> = Promise.resolve()
  const resetReleased = () => {
    releasedPromise = new Promise<void>((resolve) => {
      resolveReleased = resolve
    })
  }
  const server: FakeCodexServer = {
    relayId: options.relayId,
    pending: [],
    replies,
    prepareNextConnect: resetReleased,
    waitForReleased: () => releasedPromise,
    connect: async (handlers, reattached) => {
      activeHandlers = handlers
      let closed = false
      let outputReleased = !reattached
      const replayPending = () => {
        for (const req of server.pending) {
          activeHandlers.onServerRequest?.(req)
        }
      }
      const connection: CodexAppServerConnection = {
        pid: 42_000,
        get closed() {
          return closed
        },
        request: async (method) => {
          switch (method) {
            case 'initialize':
              return { userAgent: 'stub-codex' }
            case 'thread/start':
            case 'thread/resume':
              return {
                thread: { id: THREAD, turns: [] },
                model: 'gpt-5-codex',
                approvalPolicy: 'on-request'
              }
            case 'thread/turns/list':
              return {
                data: [
                  {
                    id: TURN,
                    status: 'inProgress',
                    itemsView: 'full',
                    startedAt: 1_700_000_000,
                    items: []
                  }
                ],
                nextCursor: null
              }
            case 'turn/start':
              queueMicrotask(() => {
                activeHandlers.onNotification?.('turn/started', {
                  threadId: THREAD,
                  turn: { id: TURN, status: 'inProgress' }
                })
                if (options.emitOnTurnStart !== false) {
                  server.pending = [options.elicitation]
                  if (outputReleased) {
                    replayPending()
                  }
                }
              })
              return { turn: { id: TURN, status: 'inProgress' } }
            case 'skills/list':
            case 'model/list':
              return { data: [] }
            default:
              return {}
          }
        },
        notify: () => {},
        respond: (id, result) => {
          replies.push({ id, result })
          server.pending = server.pending.filter((req) => req.id !== id)
          queueMicrotask(() => {
            activeHandlers.onNotification?.('turn/completed', {
              threadId: THREAD,
              turn: { id: TURN, status: 'completed' }
            })
          })
          return true
        },
        respondWithError: () => {},
        close: async () => {
          closed = true
          return true
        },
        ...(server.relayId
          ? {
              relay: codexConnectionRelay({
                child: {
                  relayId: server.relayId,
                  attachResult: null,
                  handedOff: false,
                  releaseOutput: () => {
                    outputReleased = true
                    replayPending()
                    resolveReleased?.()
                  }
                },
                reattached
              })
            }
          : {})
      }
      await handlers.onSpawned?.(42_000)
      if (!reattached || !server.relayId) {
        resolveReleased?.()
      }
      return connection
    }
  }
  return server
}

function gmailApprovalRequest(id: number | string = 101): CodexAppServerServerRequest {
  return {
    id,
    method: CODEX_MCP_ELICITATION_METHOD,
    params: {
      threadId: THREAD,
      turnId: TURN,
      message: 'Allow Gmail to send an email?',
      mode: 'form',
      requestedSchema: { type: 'object', properties: {} },
      _meta: {
        codex_approval_kind: 'mcp_tool_call',
        persist: ['session'],
        tool_params: { to: 'stub@example.invalid', subject: 'Test' }
      }
    }
  }
}

function mcpFormRequest(id: number | string = 101): CodexAppServerServerRequest {
  return {
    id,
    method: CODEX_MCP_ELICITATION_METHOD,
    params: {
      threadId: THREAD,
      turnId: TURN,
      serverName: 'stub_mcp',
      message: 'Enter a stub note',
      mode: 'form',
      requestedSchema: {
        type: 'object',
        properties: {
          note: { type: 'string', title: 'Note' }
        },
        required: ['note']
      }
    }
  }
}

const CANCELLED_APPROVAL_REPLY = {
  id: 101,
  result: {
    action: 'cancel',
    content: null,
    _meta: { codex_approval_cancellation_reason: 'user' }
  }
}

function legacyApprovalBody(
  title = 'Allow Gmail to send an email?',
  resolution: Extract<AgentJournalItemBody, { kind: 'approval' }>['resolution'] = {
    state: 'pending',
    selectedOptionId: null,
    resolvedBy: null,
    resolvedAt: null
  }
): AgentJournalItemBody {
  return {
    kind: 'approval',
    title,
    detail: null,
    options: [
      { id: 'accept', label: 'Allow', intent: 'allow_once' },
      { id: 'cancel', label: 'Deny', intent: 'reject_once' }
    ],
    resolution
  }
}

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    await fn()
  }
})

function createFakeDaemonClient(instance: string, relays: () => ProviderRelayInfo[]): DaemonClient {
  const client = {
    getDaemonIdentity: () => ({
      providerRelay: true,
      pid: process.pid,
      startedAtMs: 1_700_000_000_000,
      launchNonce: instance
    }),
    ensureConnectedWithin: async () => {},
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    connectedListeners: new DaemonClientListeners<() => void>(),
    request: (type: string) =>
      type === 'relayList'
        ? Promise.resolve({ relays: relays(), daemonInstance: instance })
        : Promise.resolve({})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: providerRelayRunLiveness only reads identity, listeners, and relayList on this test stub
  return client as unknown as DaemonClient
}

async function createRig(server: FakeCodexServer, sessionId: string) {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-elicitation-'))
  const workDir = join(root, 'work')
  const codexHome = join(root, 'codex-home')
  await mkdir(workDir, { recursive: true })
  await mkdir(codexHome, { recursive: true })
  const logger = createStructuredAgentSessionLogger()
  let clockNow = 1_700_000_000_000
  const tick = () => ++clockNow
  const daemonInstance = `test-daemon-${randomUUID()}`
  let activeServer = server
  let reattached = false
  let runtimeIndex = 0
  const incarnationSpy = vi
    .spyOn(runtimeAttribution, 'agentSessionRuntimeIncarnation')
    .mockImplementation(() => `test-incarnation-${sessionId}-${runtimeIndex}`)
  registerReattachableProviderRelayAgent('codex-app-server', { provider: 'codex' })
  const daemonClient = createFakeDaemonClient(daemonInstance, () =>
    activeServer.relayId
      ? [
          {
            relayId: activeServer.relayId,
            chatKey: sessionId,
            agent: 'codex-app-server',
            pid: 42_000,
            spawnedAtMs: 1_700_000_000_000,
            attached: false,
            exit: null,
            nextSeq: 2,
            ackedSeq: 1,
            pendingCount: activeServer.pending.length
          }
        ]
      : []
  )
  installProviderRelayRoute({
    current: async () => daemonClient,
    all: async () => [daemonClient],
    appVersion: 'test',
    idleStopMs: () => null
  })
  let store = await openTestAgentSessionRecordStore(root)
  let journalDatabase = await openTestAgentSessionDatabase(root)
  let host: StructuredAgentSessionHost

  const buildHost = () => {
    const adapter = new CodexStructuredSessionAdapter({
      providerInvocation: {
        resolveLaunchArgs: () => [],
        resolveWorkspacePath: async () => workDir,
        resolveEnvironment: async () => ({ CODEX_HOME: codexHome })
      },
      resolveLaunch: async () => {
        const rec = store.getRecord(sessionId)
        const head = rec?.providerHandleChain.at(-1)?.handle
        const resumeThreadId =
          head &&
          typeof head === 'object' &&
          'nativeId' in head &&
          typeof head.nativeId === 'string'
            ? head.nativeId
            : null
        return {
          command: 'codex',
          prefixArgs: [],
          args: ['app-server'],
          cwd: workDir,
          codexHome,
          resumeThreadId,
          env: { CODEX_HOME: codexHome }
        }
      },
      openConnection: (_launch, handlers) => {
        if (activeServer.relayId) {
          noteProviderRelayRunPlacement(
            sessionId,
            daemonClient,
            activeServer.relayId,
            daemonInstance
          )
        }
        return activeServer.connect(handlers ?? {}, reattached)
      },
      readProcessStartTime: async () => 1_700_000_000_000,
      sharedServers: () => false
    })
    const agents = new StructuredAgentRegistry([{ definition: CODEX_STRUCTURED_AGENT, adapter }])
    host = new StructuredAgentSessionHost({
      agents,
      logger,
      store,
      adapter,
      journalDatabase,
      now: () => clockNow,
      claimKeyId: `test-key-${runtimeIndex}`,
      probeOwner: createStructuredAgentSessionOwnerProbe('local', async () => ({
        outcome: 'pid-absent'
      }))
    })
    return host
  }

  buildHost()

  const unregisterRelayChat = registerPooledProviderRelayChat(sessionId, {
    reattached: () => reattached && activeServer.relayId !== undefined,
    keepable: () => activeServer.relayId !== undefined,
    detachForQuit: async () => true
  })

  cleanups.push(async () => {
    unregisterRelayChat()
    forgetListedProviderRelayChat(sessionId)
    incarnationSpy.mockRestore()
    await host.close(sessionId, 'user-close').catch(() => {})
    await host.flushAllStreamedEvents().catch(() => {})
    await closeTestAgentSessionDatabase(root)
    await rm(root, { recursive: true, force: true })
  })

  const caller = () => ({
    callerKey: `desktop:${runtimeIndex}`,
    resolvedBy: 'desktop-renderer' as const
  })
  const opId = () => createStructuredAgentSessionOperationId(() => randomUUID(), tick())

  async function attach() {
    const attempt = async (fence: number | null) => {
      const params = {
        envelope: {
          sessionId,
          clientOperationId: opId(),
          expectedRuntimeFence: fence,
          payloadFingerprint: '0'.repeat(64)
        },
        location: {
          executionHostId: 'local' as const,
          wslDistro: null,
          workspaceId: `folder:${workDir}`,
          workspaceKind: 'folder' as const
        },
        provider: 'codex' as const,
        agent: 'codex' as const,
        accountHome: { variable: 'CODEX_HOME' as const, path: codexHome },
        runtimeKind: 'native' as const
      }
      params.envelope.payloadFingerprint = computeAgentSessionPayloadFingerprint({
        method: 'agentSession.attach',
        sessionId,
        fields: attachFingerprintFields(params)
      })
      return host.attach(caller(), params)
    }
    const fence = store.getRecord(sessionId)?.lease.runtimeFence ?? null
    const first = await attempt(fence)
    if (
      !first.ok &&
      first.refusal.code === 'agent_session_checkpoint_stale' &&
      typeof first.refusal.currentFence === 'number'
    ) {
      return attempt(first.refusal.currentFence)
    }
    if (!first.ok) {
      throw new Error(`attach failed: ${JSON.stringify(first)}`)
    }
    return first
  }

  async function send(text: string) {
    const fence = store.getRecord(sessionId)!.lease.runtimeFence
    return host.send(
      caller(),
      structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId: opId(),
        expectedRuntimeFence: fence,
        body: structuredAgentSessionSendBody(text, [])
      })
    )
  }

  const promptEnvelope = (kind: 'approval' | 'question', fields: Record<string, unknown>) => ({
    sessionId,
    clientOperationId: opId(),
    expectedRuntimeFence: store.getRecord(sessionId)!.lease.runtimeFence,
    payloadFingerprint: structuredAgentSessionPayloadFingerprint({
      method: `agentSession.respondTo:${kind}`,
      sessionId,
      fields
    })
  })

  function answerApproval(itemId: string, expectedRevision: number, optionId = 'accept') {
    const fields = { itemId, expectedRevision, optionId }
    return host.respondToPrompt(caller(), {
      envelope: promptEnvelope('approval', fields),
      kind: 'approval',
      ...fields
    })
  }

  function answerQuestion(itemId: string, expectedRevision: number, text = 'hello') {
    const fields = {
      itemId,
      expectedRevision,
      answers: [{ questionId: 'q1', optionIds: [], other: text }]
    }
    return host.respondToPrompt(caller(), {
      envelope: promptEnvelope('question', fields),
      kind: 'question',
      ...fields
    })
  }

  function waitForActionable(count = 1) {
    return vi.waitFor(
      async () => {
        const work = await host.currentWorkAtRest(sessionId)
        const prompts = work?.actionablePrompts() ?? []
        expect(prompts.length).toBeGreaterThanOrEqual(count)
        return prompts
      },
      { timeout: 5_000 }
    )
  }

  /** Simulates Orca quitting while the daemon keeps the Codex process alive, then relaunching. */
  async function restartOrcaKeepingRelay(options?: {
    nextServer?: FakeCodexServer
    beforeReopen?: () => Promise<void>
  }) {
    await host.flushAllStreamedEvents({ trigger: 'quit' })
    await closeTestAgentSessionDatabase(root)
    runtimeIndex += 1
    if (options?.nextServer) {
      activeServer = options.nextServer
      reattached = options.nextServer.relayId !== undefined
    } else {
      reattached = true
    }
    if (activeServer.relayId) {
      noteProviderRelayReattachedFromLastRun(sessionId)
    } else {
      forgetListedProviderRelayChat(sessionId)
    }
    store = await openTestAgentSessionRecordStore(root)
    journalDatabase = await openTestAgentSessionDatabase(root)
    if (options?.beforeReopen) {
      await options.beforeReopen()
    }
    activeServer.prepareNextConnect()
    buildHost()
    const attached = await attach()
    expect(attached.ok).toBe(true)
    await activeServer.waitForReleased()
    await host.flushStreamedEvents(sessionId)
  }

  async function seedLegacyPromptRow(promptKey: string, body: AgentJournalItemBody) {
    const rec = store.getRecord(sessionId)!
    const journal = await SqlAgentSessionJournal.open({
      identity: {
        sessionId,
        workspaceId: rec.location.workspaceId,
        hostId: 'local',
        agent: 'codex',
        providerHandle: rec.providerHandleChain.at(-1)?.handle ?? null
      },
      database: journalDatabase,
      keptWriter: true
    })
    await journal.appendItem(codexPromptIdentity({ threadId: THREAD, promptKey }), body, {
      fence: rec.lease.runtimeFence,
      turnScope: { kind: 'thread' }
    })
    await journal.close()
  }

  return {
    get host() {
      return host
    },
    attach,
    send,
    answerApproval,
    answerQuestion,
    waitForActionable,
    restartOrcaKeepingRelay,
    seedLegacyPromptRow
  }
}

async function startPromptedRig(options: {
  sessionId: string
  relayId?: string
  elicitation?: CodexAppServerServerRequest
  emitOnTurnStart?: boolean
}) {
  const server = createFakeCodexServer({
    relayId: options.relayId,
    elicitation: options.elicitation ?? gmailApprovalRequest(101),
    emitOnTurnStart: options.emitOnTurnStart
  })
  const rig = await createRig(server, options.sessionId)
  expect((await rig.attach()).ok).toBe(true)
  expect((await rig.send('send email')).ok).toBe(true)
  return { server, rig }
}

describe('Codex kept-relay MCP elicitation identity and legacy healing', () => {
  it('keeps a single answerable Gmail-style approval card across two Orca restarts', async () => {
    const sessionId = `kept-gmail-${randomUUID()}`
    const { server, rig } = await startPromptedRig({ sessionId, relayId: 'r-codex-gmail-1' })
    const before = await rig.waitForActionable(1)
    expect(before).toHaveLength(1)
    expect(before[0]!.itemId).toContain('mcp-elicitation%3Arelay%3Ar-codex-gmail-1%3A101')

    await rig.restartOrcaKeepingRelay()
    const afterFirst = (await rig.host.currentWorkAtRest(sessionId))?.actionablePrompts() ?? []
    expect(afterFirst.map((item) => item.itemId)).toEqual([before[0]!.itemId])

    await rig.restartOrcaKeepingRelay()
    const afterSecond = (await rig.host.currentWorkAtRest(sessionId))?.actionablePrompts() ?? []
    expect(afterSecond.map((item) => item.itemId)).toEqual([before[0]!.itemId])

    const readArgs = { orcaSessionId: sessionId, limit: 30 }
    const read = await rig.host.reads.agentReadPage(sessionId, readArgs)
    expect(read.entries.filter((entry) => entry.kind === 'approval')).toHaveLength(1)

    const answered = await rig.answerApproval(
      afterSecond[0]!.itemId,
      afterSecond[0]!.revision,
      'accept'
    )
    expect(answered.ok && answered.value.resolution.state).toBe('resolved')
    expect(server.replies).toEqual([
      { id: 101, result: { action: 'accept', content: null, _meta: null } }
    ])
    expect((await rig.host.currentWorkAtRest(sessionId))?.actionablePrompts()).toEqual([])
  })

  it('keeps a single answerable MCP server form question across two Orca restarts', async () => {
    const sessionId = `kept-form-${randomUUID()}`
    const { server, rig } = await startPromptedRig({
      sessionId,
      relayId: 'r-codex-form-1',
      elicitation: mcpFormRequest(101)
    })
    const before = await rig.waitForActionable(1)
    expect(before).toHaveLength(1)
    expect(before[0]!.itemId).toContain('mcp-elicitation%3Arelay%3Ar-codex-form-1%3A101')

    await rig.restartOrcaKeepingRelay()
    await rig.restartOrcaKeepingRelay()

    const prompts = (await rig.host.currentWorkAtRest(sessionId))?.actionablePrompts() ?? []
    expect(prompts.map((item) => item.itemId)).toEqual([before[0]!.itemId])

    const answered = await rig.answerQuestion(prompts[0]!.itemId, prompts[0]!.revision, 'hello')
    expect(answered.ok && answered.value.resolution.state).toBe('resolved')
    expect(server.replies).toEqual([
      { id: 101, result: { action: 'accept', content: { note: 'hello' }, _meta: null } }
    ])
    expect((await rig.host.currentWorkAtRest(sessionId))?.actionablePrompts()).toEqual([])
  })

  it('heals a chat already holding 3 legacy UUID copies into 1 working card with no Cancelled receipts', async () => {
    const sessionId = `kept-heal-${randomUUID()}`
    const { server, rig } = await startPromptedRig({
      sessionId,
      relayId: 'r-codex-heal-1',
      emitOnTurnStart: false
    })
    await vi.waitFor(async () => {
      const work = await rig.host.currentWorkAtRest(sessionId)
      expect(work?.working()).toBe(true)
    })
    await rig.host.flushStreamedEvents(sessionId)

    // Seed 3 stuck legacy copies exactly as Orca 1.4.290 / 1.4.291 wrote them before upgrade.
    const legacyApproval = legacyApprovalBody()
    server.pending = [gmailApprovalRequest(101)]
    await rig.restartOrcaKeepingRelay({
      beforeReopen: async () => {
        for (const uuid of [
          '11111111-1111-4111-8111-111111111111',
          '22222222-2222-4222-8222-222222222222',
          '33333333-3333-4333-8333-333333333333'
        ]) {
          await rig.seedLegacyPromptRow(`mcp-elicitation:${uuid}:101`, legacyApproval)
        }
      }
    })

    const prompts = (await rig.host.currentWorkAtRest(sessionId))?.actionablePrompts() ?? []
    expect(prompts).toHaveLength(1)
    expect(prompts[0]!.itemId).toContain('mcp-elicitation%3Arelay%3Ar-codex-heal-1%3A101')

    const history = await rig.host.history({ sessionId, direction: 'tail', limit: 30 })
    const approvalRows = (history.page?.items ?? []).filter((item) => item.body.kind === 'approval')
    expect(approvalRows).toHaveLength(1)
    expect(
      approvalRows.some(
        (item) => item.body.kind === 'approval' && item.body.resolution.state === 'cancelled'
      )
    ).toBe(false)

    const answered = await rig.answerApproval(prompts[0]!.itemId, prompts[0]!.revision, 'cancel')
    expect(answered.ok).toBe(true)
    expect(server.replies).toEqual([CANCELLED_APPROVAL_REPLY])
  })

  it('refuses an old answer when Codex itself restarts onto a new relay reusing the same request id', async () => {
    const sessionId = `kept-codex-restart-${randomUUID()}`
    const { rig } = await startPromptedRig({ sessionId, relayId: 'r-codex-first' })
    const firstPrompt = (await rig.waitForActionable(1))[0]!
    expect(firstPrompt.itemId).toContain('mcp-elicitation%3Arelay%3Ar-codex-first%3A101')

    // Codex restarts on a brand-new relay reusing JSON-RPC request id 101.
    const secondServer = createFakeCodexServer({
      relayId: 'r-codex-second',
      elicitation: gmailApprovalRequest(101)
    })
    secondServer.pending = [gmailApprovalRequest(101)]
    await rig.restartOrcaKeepingRelay({ nextServer: secondServer })

    const secondPrompts = (await rig.host.currentWorkAtRest(sessionId))?.actionablePrompts() ?? []
    expect(secondPrompts).toHaveLength(1)
    expect(secondPrompts[0]!.itemId).toContain('mcp-elicitation%3Arelay%3Ar-codex-second%3A101')
    expect(secondPrompts[0]!.itemId).not.toBe(firstPrompt.itemId)

    // Answering with the old app-server's itemId must be refused.
    const staleAnswer = await rig.answerApproval(firstPrompt.itemId, firstPrompt.revision, 'accept')
    expect(staleAnswer.ok).toBe(false)
    expect(secondServer.replies).toEqual([])

    // Answering the new app-server's card succeeds.
    const freshAnswer = await rig.answerApproval(
      secondPrompts[0]!.itemId,
      secondPrompts[0]!.revision,
      'cancel'
    )
    expect(freshAnswer.ok).toBe(true)
    expect(secondServer.replies).toEqual([CANCELLED_APPROVAL_REPLY])
  })

  it('propagates relayId through shared kept Codex servers so elicitations share the server fence', () => {
    const physicalConnection: CodexAppServerConnection = {
      pid: 42_000,
      closed: false,
      request: async () => ({}),
      notify: () => {},
      respond: () => true,
      respondWithError: () => {},
      close: async () => true,
      relay: codexConnectionRelay(
        {
          child: {
            relayId: 'r-shared-codex-7',
            attachResult: null,
            handedOff: false,
            releaseOutput: () => {}
          },
          reattached: false
        },
        false
      )
    }
    const routerStub: ConstructorParameters<typeof CodexSharedServerKeep>[0]['router'] =
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CodexSharedServerKeep.relayId only reads physicalConnection.relay.relayId
      {} as never
    const keep = new CodexSharedServerKeep({
      leases: new Set(),
      router: routerStub,
      physicalConnection,
      exited: false,
      ended: () => {},
      stop: async () => true
    })
    const hostStub: CodexSharedLeaseHost =
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: codexSharedLeaseRelayView only reads host.relay on this minimal lease fixture
      { relay: keep } as unknown as CodexSharedLeaseHost
    const lease: CodexSharedServerLease =
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: codexSharedLeaseRelayView reads only the listed fields of CodexSharedServerLease
      {
        host: hostStub,
        keepable: true,
        restored: true,
        open: true,
        threads: new Set<string>(),
        endQuietly: () => {},
        heldByOther: () => false,
        claim: () => {}
      } as unknown as CodexSharedServerLease

    const relayView = codexSharedLeaseRelayView(lease)
    expect(relayView?.relayId).toBe('r-shared-codex-7')
    const prompts = [new CodexPromptRegistry(), new CodexPromptRegistry()].map((registry) => {
      registry.useRelayFence(relayView!.relayId!)
      return registry.register(gmailApprovalRequest(101))
    })
    expect(prompts[0]?.promptKey).toBe('mcp-elicitation:relay:r-shared-codex-7:101')
    expect(prompts[1]?.promptKey).toBe(prompts[0]?.promptKey)
  })

  it('keeps random per-registry fencing unchanged when running without a relay', async () => {
    const sessionId = `non-relayed-${randomUUID()}`
    const { server, rig } = await startPromptedRig({ sessionId })
    const [prompt] = await rig.waitForActionable(1)
    expect(prompt!.itemId).toContain('mcp-elicitation%3A')
    expect(prompt!.itemId).not.toContain('relay%3A')

    const secondRegistry = new CodexPromptRegistry()
    const secondPrompt = secondRegistry.register(gmailApprovalRequest(101))
    expect(secondPrompt?.promptKey).not.toContain('relay:')

    const answered = await rig.answerApproval(prompt!.itemId, prompt!.revision, 'cancel')
    expect(answered.ok).toBe(true)
    expect(server.replies).toEqual([CANCELLED_APPROVAL_REPLY])
  })

  it('reads historical 1.4.290/1.4.291 resolved elicitation rows untouched while healing legacy pending rows', async () => {
    const sessionId = `old-data-${randomUUID()}`
    const { rig } = await startPromptedRig({ sessionId, relayId: 'r-codex-old-data' })
    await rig.waitForActionable(1)

    await rig.restartOrcaKeepingRelay({
      beforeReopen: async () => {
        await rig.seedLegacyPromptRow(
          'mcp-elicitation:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:99',
          legacyApprovalBody('Allow Gmail to send an earlier email?', {
            state: 'resolved',
            selectedOptionId: 'cancel',
            resolvedBy: 'desktop:1.4.290',
            resolvedAt: 1_700_000_000_000
          })
        )
        await rig.seedLegacyPromptRow(
          'mcp-elicitation:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:101',
          legacyApprovalBody()
        )
      }
    })

    const history = await rig.host.history({ sessionId, direction: 'tail', limit: 30 })
    const approvals = (history.page?.items ?? []).filter((item) => item.body.kind === 'approval')
    expect(approvals).toHaveLength(2)
    const historical = approvals.find((item) =>
      item.itemId.includes('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
    )
    expect(historical?.body.kind === 'approval' ? historical.body.resolution.state : null).toBe(
      'resolved'
    )
    const live = approvals.find((item) => item.itemId.includes('relay%3Ar-codex-old-data%3A101'))
    expect(live?.body.kind === 'approval' ? live.body.resolution.state : null).toBe('pending')

    const readArgs = { orcaSessionId: sessionId, limit: 30 }
    const read = await rig.host.reads.agentReadPage(sessionId, readArgs)
    const pendingEntries = read.entries.filter(
      (entry) => entry.kind === 'approval' && entry.pending
    )
    expect(pendingEntries).toHaveLength(1)
  })
})
