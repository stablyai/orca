import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { releaseUnprovenAgentSessionOwner } from '../../../runtime/agent-session/ownership/agent-session-lease-transitions'
import type { AgentSessionOptionsReplacement } from '#shared/agent-session/options/protocol/agent-session-options-replacement'
import type { AgentModelCatalogReadParams } from '../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { startCodexTurn } from '../../../codex/structured/turns/codex-structured-turn-start'
import { createCodexDispatchEchoes } from '../../../codex/structured/turns/codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from '../../../codex/structured/turns/codex-structured-turn-open-wait'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/acp/antigravity-acp-launch-spec'
import { ANTIGRAVITY_RESTART } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  ACP_PROTOCOL_VERSION,
  type InitializeResponse
} from '../../generated/acp-protocol.generated'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { setupAcpSession, type AcpSessionStartOptions } from '../../protocol/acp-session-setup'
import { AcpAgentError } from '../../transport/acp-errors'
import { initializeAcpStructuredSession } from './acp-structured-handshake'
import { FakeAcpChild } from '../../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../../process/testing/acp-scripted-agent.test-support'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import type { AcpStructuredSession } from '../acp-structured-session-contract'
import { AcpStructuredChildren } from '../children/acp-structured-child-lifecycle'
import { acpPoisonedSessionItemId } from './acp-session-reopen-failure'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  type AtRestAgentSessionOptionsReplacement,
  replaceAgentSessionRecordOptions,
  replaceAtRestAgentSessionOptionsBatch
} from '../../../runtime/agent-session/records/agent-session-record-options'
import { AgentSessionJournal } from '../../../native-chat/agent-session-journal/store/journal-store'
import { savedItemRecorded } from '../../../native-chat/agent-session-journal/chat-reads/journal-provider-turn-saved'
import { createDeferredStructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { applyStructuredAgentSessionLaunchOptionsBatch } from '../../../native-chat/agent-session-wire/options/structured-agent-session-launch-options'
import { providerTimelineSink } from '../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { acpStructuredAgentDefinition } from '../acp-structured-agent-definitions'
import { applyAcpSessionOption } from '../../options/acp-session-option-write'
import { prepareAcpMessageOptions } from '../../turns/acp-message-execution-options'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'

const folders: string[] = []
afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function openAntigravityChat(
  input: {
    persistedOptions?: Record<string, string>
    poisoned?: boolean
    durablePoisoned?: boolean
    returnOldId?: boolean
    modelOffered?: boolean
    currentModelId?: string
    lossKeys?: readonly { key: string; reason: string }[]
    cursor?: string
    mcpServers?: { name: string; command: string; args: string[]; env: [] }[]
    botScopedMcp?: true
  } = {}
) {
  const spec = ANTIGRAVITY_LAUNCH_SPEC
  const agent = new AcpScriptedAgent()
  const cwd = tmpdir()
  const nativeId = 'earlier-session'
  const savedModel = 'gemini-4-carbon'
  const available = input.modelOffered ? savedModel : 'gemini-4-neon-high'
  const providerSessionId = input.returnOldId ? nativeId : 'replacement-session'
  const { persistedOptions } = input
  let activeModel = input.currentModelId ?? savedModel
  let promptModel: string | undefined
  const availableModels = persistedOptions
    ? [
        { modelId: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
        { modelId: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }
      ]
    : [{ modelId: available, name: available }]
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {} } }
    })
  )
  agent.on('session/resume', (frame) =>
    agent.reply(frame, {
      models: { currentModelId: activeModel, availableModels }
    })
  )
  agent.on('session/new', (frame) =>
    agent.reply(frame, {
      sessionId: providerSessionId,
      models: { currentModelId: available, availableModels }
    })
  )
  agent.on('session/set_model', (frame) => {
    const { params } = frame
    if (
      params &&
      typeof params === 'object' &&
      'modelId' in params &&
      typeof params.modelId === 'string'
    ) {
      activeModel = params.modelId
    }
    agent.reply(frame, {})
  })
  agent.on('session/prompt', (frame) => {
    if (persistedOptions) {
      promptModel = activeModel
      agent.reply(frame, { stopReason: 'end_turn' })
    } else {
      agent.fail(frame, -32603, 'Internal error', {
        details: 'INVALID_ARGUMENT (code 400): Corrupted thought signature'
      })
    }
  })
  const connection = new FakeAcpChild({ command: 'agy', args: [], cwd, env: {} }, {}, agent)
  const lost: Error[] = []
  const poison = new Set(input.poisoned ? [nativeId] : [])
  const options = new AcpStructuredOptions(persistedOptions ? spec.dialect : undefined)
  const child = {
    ended: false,
    closeRequested: false,
    journalClosed: null,
    connection,
    spec,
    ...(persistedOptions ? { sessionId: 'chat-1', fence: 2, options } : {})
  }
  let lane: AcpStructuredLane | undefined
  const clear = () => {
    lane?.dispose()
    lane = undefined
  }
  const start = {
    acquire: {
      identity: { sessionId: 'chat-1' },
      fence: 2,
      permissionMode: 'own',
      options: persistedOptions
    },
    signal: new AbortController().signal,
    deps: { now: () => 42 },
    launch: {
      spec,
      cwd,
      env: {},
      intendedOptions: persistedOptions,
      ...(input.mcpServers ? { mcpServers: input.mcpServers } : {}),
      ...(input.botScopedMcp ? { botScopedMcp: true as const } : {}),
      resume: {
        sessionId: nativeId,
        key: 'earlier-key',
        cursor: input.cursor ?? '{"v":1,"auth":"agy-login","model":"gemini-4-carbon","mcp":[]}',
        ...(input.durablePoisoned ? { poisoned: true } : {}),
        mayBeUnsaved: async () => false,
        lossKeys: input.lossKeys ?? []
      }
    },
    connection,
    options,
    prompts: { withdrawAll: () => {}, withdrawPrompt: () => {} },
    child,
    abandoned: () => false,
    lanes: {
      create: (id: string) =>
        (lane = new AcpStructuredLane({
          sessionId: 'chat-1',
          providerSessionId: id,
          agent: spec.agent,
          agentName: 'Antigravity',
          generation: 'generation-2',
          dialect: spec.dialect,
          sink: { tryAppendTransition: () => ({ accepted: true }) },
          logger: { warn: () => {}, error: () => {} },
          onFailed: () => {},
          onInputAccepted: () => {}
        })),
      clear,
      finishLoad: () => null
    },
    onSettled: () => {},
    onSessionLost: (error: Error) => lost.push(error),
    poisoned: { has: (id: string) => poison.has(id), clear: (id: string) => poison.delete(id) }
  }
  try {
    const opened = await initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the unused launch and child fields are outside this in-memory handshake.
      start as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the successful handshake installs the turn handler on its child.
    const session = child as unknown as AcpStructuredSession
    if (persistedOptions) {
      const { signal } = start
      const bound = { agent: spec.agent, timeoutMs: 5_000, signal }
      await prepareAcpMessageOptions(
        session,
        persistedOptions,
        (key, value) => applyAcpSessionOption(session, { key, value }, bound),
        () => true,
        signal
      )
    }
    const turns = session.turns!
    turns.dispatch(
      { clientMessageId: 'send-1', requestedAt: 42, prompt: [{ type: 'text', text: 'Continue' }] },
      'cancel'
    )
    await turns.whenIdle()
    return {
      promptModel,
      link: opened.link,
      frames: agent.frames,
      lost,
      options,
      acceptsRequests: turns.acceptsRequests
    }
  } finally {
    clear()
    agent.close()
  }
}

describe('an Antigravity chat open', () => {
  it('persists poisoned provider session state across an AcpStructuredChildren restart', async () => {
    const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-poisoned-restart-'))
    folders.push(stateDirectory)
    const sessionId = 'chat-poison-restart'
    const nativeId = 'earlier-session'
    const database = await openTestAgentSessionDatabase(stateDirectory)
    try {
      const journal = await AgentSessionJournal.open({
        database,
        identity: {
          sessionId,
          workspaceId: 'ws-1',
          hostId: 'local',
          agent: 'antigravity',
          providerHandle: { transport: 'acp', agent: 'antigravity', nativeId }
        }
      })
      try {
        const events = createDeferredStructuredAgentSessionEventSink({
          sessionId,
          logger: { warn: () => {}, error: () => {} }
        })
        events.bind({ journal, fence: 1, publish: () => {} })
        const lane = new AcpStructuredLane({
          sink: providerTimelineSink(events.sink)!,
          sessionId,
          providerSessionId: nativeId,
          agent: 'antigravity',
          agentName: 'Antigravity',
          generation: 'generation-1',
          dialect: ANTIGRAVITY_LAUNCH_SPEC.dialect,
          logger: { warn: () => {}, error: () => {} },
          onFailed: () => {},
          onInputAccepted: () => {}
        })
        const children = new AcpStructuredChildren(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connectionLost only reads spec and stopGraceMs from deps.
          { spec: ANTIGRAVITY_LAUNCH_SPEC, stopGraceMs: 10 } as unknown as ConstructorParameters<
            typeof AcpStructuredChildren
          >[0]
        )
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connectionLost only reads these session fields.
        const session = {
          sessionId,
          fence: 1,
          acquisitionGeneration: 'generation-1',
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          resumed: true,
          ended: false,
          closeRequested: false,
          journalClosed: null,
          failureClose: null,
          lane,
          prompts: { clear: () => {} },
          turns: { steerCancel: { clear: () => {} }, end: () => {}, heldSends: new Set<string>() },
          connection: { close: async () => true, stderrTail: () => '' },
          dispose: () => {}
        } as unknown as AcpStructuredSession
        children.sessions.set(sessionId, session)
        children.connectionLost(
          session,
          new AcpAgentError(-32603, 'INVALID_ARGUMENT (code 400): Corrupted thought signature')
        )
        await children.closeAll([])
        await events.drained()

        // Fresh AcpStructuredChildren simulates an Orca restart with empty in-memory poison map.
        const freshChildren = new AcpStructuredChildren(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the empty in-memory poison map is checked after restart.
          { spec: ANTIGRAVITY_LAUNCH_SPEC } as unknown as ConstructorParameters<
            typeof AcpStructuredChildren
          >[0]
        )
        expect(freshChildren.isPoisonedSession(nativeId)).toBe(false)
        const durablePoisoned = await savedItemRecorded(
          {
            hasProviderTurn: async () => true,
            hasRecordedItem: (_id, itemId) => journal.reads.hasRecordedItem(itemId)
          },
          sessionId,
          acpPoisonedSessionItemId('antigravity', sessionId, nativeId)
        )
        expect(durablePoisoned).toBe(true)

        const reopened = await openAntigravityChat({ durablePoisoned, modelOffered: true })
        expect(reopened.link?.replaces?.reason).toBe('poisoned')
        expect(reopened.frames.map(({ method }) => method)).toEqual([
          'initialize',
          'session/new',
          'session/prompt'
        ])
      } finally {
        await journal.close()
      }
    } finally {
      await closeTestAgentSessionDatabase(stateDirectory)
    }
  })
})

describe('pre-session authenticate failure on reopen', () => {
  async function reopenAntigravityWithApiKey(options: {
    authMethods?: InitializeResponse['authMethods']
    antigravityChatAuth?: AntigravityChatAuthConfig
    kept?: boolean
    cursor?: string
    adopted?: true
    lossKeys?: readonly { key: string; reason: string }[]
    commitSessionMigration?: () => Promise<void>
    discardSessionMigration?: () => Promise<void>
    poisoned?: Set<string>
    abandoned?: () => boolean
    mayBeUnsaved?: () => Promise<boolean>
    request: (method: string, params: unknown) => Promise<unknown>
  }) {
    const initialized: InitializeResponse = {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
      authMethods: options.authMethods ?? [
        { id: 'oauth-personal', name: 'Google' },
        { id: 'gemini-api-key', name: 'Gemini API key' }
      ]
    }
    const calls: string[] = []
    const warnings: unknown[] = []
    const connection = {
      exited: false,
      closed: false,
      ...(options.kept ? { kept: {} } : {}),
      stderrTail: () => '',
      initialize: async () => initialized,
      requestExtension: async () => {
        throw new AcpAgentError(-32601, 'Method not found')
      },
      start: async (
        startOptions: AcpSessionStartOptions,
        accept: (started: Awaited<ReturnType<typeof setupAcpSession>>) => void
      ) =>
        setupAcpSession(
          initialized,
          startOptions,
          async (method, params, schema, received) => {
            calls.push(method)
            const parsed = schema.parse(await options.request(method, params))
            received?.(parsed)
            return parsed
          },
          accept
        )
    }
    const launch = {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      cwd: tmpdir(),
      env: {},
      antigravityChatAuth: options.antigravityChatAuth ?? { method: 'gemini-api-key' as const },
      ...(options.commitSessionMigration
        ? { commitSessionMigration: options.commitSessionMigration }
        : {}),
      ...(options.discardSessionMigration
        ? { discardSessionMigration: options.discardSessionMigration }
        : {}),
      resume: {
        sessionId: 'saved-conv-1',
        key: 'k',
        ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
        ...(options.adopted ? { adopted: true as const } : {}),
        mayBeUnsaved: options.mayBeUnsaved ?? (async () => false),
        lossKeys: options.lossKeys ?? []
      }
    }
    const applied: ProviderTimelineEvent[] = []
    const lane = {
      dispose: () => {},
      apply: (events: readonly ProviderTimelineEvent[]) => {
        applied.push(...events)
      },
      translator: { finishLoad: () => {}, contextModels: () => [] }
    }
    const input = {
      acquire: { identity: { sessionId: 'chat-1' }, fence: 1, permissionMode: 'own' as const },
      signal: new AbortController().signal,
      deps: {
        now: () => 42,
        logger: { warn: (...args: unknown[]) => warnings.push(args) }
      },
      launch,
      connection,
      options: new AcpStructuredOptions(),
      prompts: { withdrawAll: () => {}, withdrawPrompt: () => {} },
      child: {
        ended: false,
        closeRequested: false,
        journalClosed: null,
        connection,
        spec: launch.spec,
        permissionModes: launch.spec.permissionModeConfig?.values
      },
      abandoned: options.abandoned ?? (() => false),
      ...(options.poisoned ? { poisoned: options.poisoned } : {}),
      lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
      onSettled: () => {},
      onSessionLost: () => {}
    }
    const result = initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the handshake-read members are exercised here.
      input as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
    )
    return { result, calls, warnings, applied }
  }

  const listedModels = {
    currentModelId: 'gemini-4-neon-high',
    availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
  }

  it('commits staged session migration only after session/resume succeeds, and discards on replacement takeovers', async () => {
    const commitFailed = vi.fn(async () => undefined)
    const discardFailed = vi.fn(async () => undefined)
    const failed = await reopenAntigravityWithApiKey({
      commitSessionMigration: commitFailed,
      discardSessionMigration: discardFailed,
      request: async (method) => {
        if (method === 'session/resume') {
          throw new AcpAgentError(-32002, 'Conversation not found')
        }
        return method === 'session/new'
          ? { sessionId: 'replacement-conv', models: listedModels }
          : {}
      }
    })
    await failed.result
    expect(commitFailed).not.toHaveBeenCalled()
    expect(discardFailed).toHaveBeenCalledOnce()

    const commitMcp = vi.fn(async () => undefined)
    const discardMcp = vi.fn(async () => undefined)
    const preResumeReplace = await reopenAntigravityWithApiKey({
      cursor: '{"v":1,"auth":"gemini-api-key"}',
      commitSessionMigration: commitMcp,
      discardSessionMigration: discardMcp,
      request: async (method) =>
        method === 'session/new' ? { sessionId: 'replacement-conv', models: listedModels } : {}
    })
    await preResumeReplace.result
    expect(commitMcp).not.toHaveBeenCalled()
    expect(discardMcp).toHaveBeenCalledOnce()

    const commitPoisoned = vi.fn(async () => undefined)
    const discardPoisoned = vi.fn(async () => undefined)
    const poisonedReplace = await reopenAntigravityWithApiKey({
      poisoned: new Set(['saved-conv-1']),
      commitSessionMigration: commitPoisoned,
      discardSessionMigration: discardPoisoned,
      request: async (method) =>
        method === 'session/new' ? { sessionId: 'replacement-conv', models: listedModels } : {}
    })
    await poisonedReplace.result
    expect(commitPoisoned).not.toHaveBeenCalled()
    expect(discardPoisoned).toHaveBeenCalledOnce()

    const commitOk = vi.fn(async () => undefined)
    const discardOk = vi.fn(async () => undefined)
    const ok = await reopenAntigravityWithApiKey({
      commitSessionMigration: commitOk,
      discardSessionMigration: discardOk,
      request: async () => ({ models: listedModels })
    })
    await ok.result
    expect(commitOk).toHaveBeenCalledOnce()
    expect(discardOk).not.toHaveBeenCalled()

    const commitKept = vi.fn(async () => undefined)
    const discardKept = vi.fn(async () => undefined)
    const kept = await reopenAntigravityWithApiKey({
      kept: true,
      commitSessionMigration: commitKept,
      discardSessionMigration: discardKept,
      request: async () => ({})
    })
    await kept.result
    expect(commitKept).not.toHaveBeenCalled()
    expect(discardKept).not.toHaveBeenCalled()

    // Cancellation during acpReopenTakeover's awaited mayBeUnsaved() must not discard staged files.
    let cancelled = false
    const discardCancelled = vi.fn(async () => undefined)
    const cancelledTakeover = await reopenAntigravityWithApiKey({
      discardSessionMigration: discardCancelled,
      abandoned: () => cancelled,
      mayBeUnsaved: async () => {
        cancelled = true
        return false
      },
      request: async (method) => {
        if (method === 'session/resume') {
          throw new AcpAgentError(-32002, 'Conversation not found')
        }
        return method === 'session/new' ? { sessionId: 'replacement-conv' } : {}
      }
    })
    await expect(cancelledTakeover.result).rejects.toThrow()
    expect(discardCancelled).not.toHaveBeenCalled()
  })

  it('explains cursorless model mismatch; keeps unreadable and prior rows distinct', async () => {
    const warningTexts = (events: readonly ProviderTimelineEvent[]) =>
      events.flatMap((event) =>
        event.type === 'item.update' && event.lossWarning && event.body.kind === 'status'
          ? [{ item: event.item, text: event.body.text }]
          : []
      )
    const unlistedModels = {
      currentModelId: 'gemini-4-carbon',
      availableModels: listedModels.availableModels
    }
    for (const cursor of [undefined, '']) {
      const run = await reopenAntigravityWithApiKey({
        adopted: true,
        ...(cursor !== undefined ? { cursor } : {}),
        lossKeys: [{ key: 'older', reason: 'backend-changed' }],
        request: async (method) =>
          method === 'session/resume'
            ? { models: unlistedModels }
            : method === 'session/new'
              ? { sessionId: 'replacement-conv', models: listedModels }
              : {}
      })
      await run.result
      expect(warningTexts(run.applied)).toEqual([
        { item: 'session-not-restored:older', text: ANTIGRAVITY_RESTART.unknown },
        { item: 'session-not-restored:k', text: ANTIGRAVITY_RESTART.models }
      ])
    }

    const unreadable = await reopenAntigravityWithApiKey({
      adopted: true,
      cursor: '{',
      request: async (method) =>
        method === 'session/new' ? { sessionId: 'replacement-conv', models: listedModels } : {}
    })
    await unreadable.result
    expect(warningTexts(unreadable.applied)).toEqual([
      { item: 'session-not-restored:k', text: ANTIGRAVITY_RESTART.unreadable }
    ])
  })
})

describe('clearing a pinned bot model', () => {
  const firstId = 'chat-1'
  const old = { model: 'old' }
  const acp = acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC)
  function launchSyncHarness(
    provider: string,
    initialOptions: Record<string, string>,
    read: (params: AgentModelCatalogReadParams) => AgentSessionModelCatalogResult
  ) {
    const released = { claimStatus: 'released', ownerProcess: null } as const
    const lease = agentSessionLeaseFixture({ sessionId: firstId, ...released })
    const record = { ...agentSessionRecordFixture(lease), provider, options: initialOptions }
    const records = new Map<string, AgentSessionRecord>([[firstId, record]])
    const definition = provider === 'codex' ? CODEX_STRUCTURED_AGENT : acp
    const store = {
      deletedChats: { hasSession: () => false },
      isSessionUnreadable: () => false,
      getConversation: (id: string) => records.get(id),
      getRecord: (id: string) => records.get(id) ?? null,
      replaceSessionOptions: async (patch: AgentSessionOptionsReplacement) => {
        const next = replaceAgentSessionRecordOptions(records.get(patch.sessionId)!, patch)
        records.set(patch.sessionId, next)
        return next
      },
      replaceAtRestOptions: async (batch: AtRestAgentSessionOptionsReplacement[]) =>
        replaceAtRestAgentSessionOptionsBatch(records, batch)
    }
    const operations: Promise<unknown>[] = []
    const context = {
      trackProviderOperation: (op: Promise<unknown>) => operations.push(op),
      deps: {
        store,
        adapter: {},
        agents: { definition: () => definition },
        logger: { warn: () => {}, error: () => {} },
        launchAccountHome: async () => ({ variable: 'GEMINI_HOME', path: '/fixture/next' }),
        modelCatalog: {
          prepareSaved: async (params: AgentModelCatalogReadParams) => read(params),
          read: async (params: AgentModelCatalogReadParams) =>
            provider === 'codex' && params.verifiedOnly ? { origin: 'unknown' } : read(params)
        }
      },
      sessions: new Map(),
      startFlights: new Map(),
      serialize: <T>(_id: string, fn: () => Promise<T>) => fn(),
      now: () => 42,
      publishRecordNotes: () => {}
    }
    type Host = Parameters<typeof applyStructuredAgentSessionLaunchOptionsBatch>[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host context for launch-options sync.
    const host = context as unknown as Host
    const clear = (options: Record<string, string> = {}) =>
      applyStructuredAgentSessionLaunchOptionsBatch(host, [...records.keys()], {
        provider,
        editedKeys: ['model'],
        options,
        previousOptions: initialOptions,
        changedBy: { at: 42, via: 'settings' }
      })
    return { ...context, records, clear, operations }
  }

  async function resumeAndPromptAntigravity(persistedOptions: Record<string, string>) {
    const opened = await openAntigravityChat({
      persistedOptions,
      currentModelId: 'gemini-2.5-pro',
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-2.5-flash","mcp":[]}'
    })
    return opened.promptModel
  }

  it('runs the announced default after clearing a pinned Antigravity model, and keeps Flash without a clear', async () => {
    const saved = listing('gemini-2.5-pro')
    saved.models[0].label = 'Gemini 2.5 Pro'
    const cleared = launchSyncHarness('antigravity', { model: 'gemini-2.5-flash' }, () => saved)
    await cleared.clear()
    const clearedRecord = cleared.records.get(firstId)!
    expect(await resumeAndPromptAntigravity(clearedRecord.options ?? {})).toBe('gemini-2.5-pro')
    expect(clearedRecord.pendingModelChange).toMatchObject({
      fromModel: 'gemini-2.5-flash',
      toModel: 'gemini-2.5-pro',
      toModelLabel: 'Gemini 2.5 Pro'
    })

    expect(await resumeAndPromptAntigravity({ model: 'gemini-2.5-flash' })).toBe('gemini-2.5-flash')
  })

  const listing = (
    id: string,
    declaredDefaultEffort?: string | null
  ): Exclude<AgentSessionModelCatalogResult, { origin: 'unknown' }> => ({
    origin: 'probe',
    fetchedAt: 1,
    models: [
      {
        id,
        label: `Default ${id}`,
        isDefault: true,
        defaultEffort: declaredDefaultEffort === undefined ? undefined : 'high',
        declaredDefaultEffort,
        efforts: ['low', 'high'].map((value) => ({ value, label: value }))
      }
    ]
  })

  it('keeps each seat’s model and labels together across workspace changes and catalog refreshes', async () => {
    const reads = new Set<string>()
    const { records, deps, clear } = launchSyncHarness('omp', old, ({ sessionId }) => {
      const id = sessionId!
      const result = listing(reads.has(id) ? 'changed' : id)
      reads.add(id)
      result.models.push({ id: 'old', label: `Old ${id}`, isDefault: false, efforts: [] })
      return result
    })
    const first = records.get(firstId)!
    let lookups = 0
    deps.launchAccountHome = async () => ({ variable: 'HOME', path: String(++lookups) })
    const location = { ...first.location, workspaceId: 'ws-2' }
    records.set('chat-2', { ...first, sessionId: 'chat-2', location })
    await clear()
    expect(lookups).toBe(1)
    for (const [id, record] of records) {
      expect.soft(record.options).toEqual({ model: id })
      expect
        .soft(record.pendingModelChange)
        .toMatchObject({ fromModelLabel: `Old ${id}`, toModelLabel: `Default ${id}` })
    }
  })

  const saved = listing('new')
  saved.models.push({ id: 'old', label: 'Previous name', isDefault: false, efforts: [] })
  const labels = { fromModelLabel: 'Previous name', toModelLabel: 'Default new' }

  it.each(['codex', 'claude'])(
    'keeps saved labels when %s cannot resolve a login',
    async (agent) => {
      const { records, deps, clear } = launchSyncHarness(agent, old, () => saved)
      deps.launchAccountHome = async () => {
        throw new Error('offline')
      }
      await clear(agent === 'codex' ? { model: 'new' } : {})
      expect(records.get(firstId)?.pendingModelChange).toMatchObject(labels)
    }
  )

  it('retries a clear after a slow start during a failed login read', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] })
    onTestFinished(() => void vi.useRealTimers())
    const start = Promise.withResolvers<void>()
    const chat = launchSyncHarness('codex', old, ({ records, deadline }) =>
      records?.live && deadline === Date.now() + 3_000 ? saved : { origin: 'unknown' }
    )
    chat.deps.launchAccountHome = async () => {
      chat.startFlights.set(firstId, { outcome: start.promise })
      throw new Error('offline')
    }
    await chat.clear()
    vi.setSystemTime(4_000)
    const record = chat.records.get(firstId)!
    const lease = agentSessionLeaseFixture({ sessionId: firstId, runtimeFence: 8 })
    chat.records.set(firstId, { ...record, lease })
    chat.sessions.set(firstId, { child: { accountHome: record.accountHome } })
    chat.startFlights.delete(firstId)
    start.resolve()
    await Promise.all(chat.operations)
    expect(chat.records.get(firstId)?.options).toEqual({ model: 'new' })
    expect(chat.records.get(firstId)?.pendingModelChange).toMatchObject(labels)
  })

  it('stops looking up cold chats after the first saved stamp times out', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] })
    onTestFinished(() => void vi.useRealTimers())
    const initial = { model: 'old', effort: 'low' }
    let lookups = 0
    const { records, clear } = launchSyncHarness('codex', initial, ({ deadline }) => {
      lookups++
      vi.setSystemTime(deadline ?? 0)
      return { origin: 'unknown' }
    })
    for (const sessionId of ['chat-2', 'chat-3']) {
      records.set(sessionId, { ...records.get(firstId)!, sessionId })
    }
    const before = structuredClone(records)
    await clear()
    expect(lookups).toBe(1)
    expect(records).toEqual(before)
  })

  it('retries a clear when restart recovery releases the owner during lookup', async () => {
    const { records, clear, operations } = launchSyncHarness('codex', old, () => {
      const record = records.get(firstId)!
      if (record.lease.handoffStage === 'recovering') {
        const released = releaseUnprovenAgentSessionOwner({ record, expectedFence: 7, now: 41 })
        records.set(firstId, released)
      }
      return listing('new')
    })
    const lease = agentSessionLeaseFixture({ sessionId: firstId, handoffStage: 'recovering' })
    records.set(firstId, { ...records.get(firstId)!, lease })
    await clear()
    await Promise.all(operations)
    expect(records.get(firstId)?.options).toEqual({ model: 'new' })
  })

  it('uses the running login and otherwise the next launch login', async () => {
    const { records, sessions, clear } = launchSyncHarness('antigravity', old, ({ records }) => {
      const home = records?.scoped?.accountHome
      return listing(home && 'path' in home ? home.path : 'stale')
    })
    records.set('live', { ...records.get(firstId)!, sessionId: 'live' })
    const accountHome = { variable: 'GEMINI_HOME', path: '/fixture/live' }
    sessions.set('live', { child: { accountHome } })
    await clear()
    expect(records.get(firstId)?.options).toEqual({ model: '/fixture/next' })
    expect(records.get('live')?.options).toEqual({ model: '/fixture/live' })
  })

  it('ignores unverified and unavailable display rows', async () => {
    const initial = { model: 'old', effort: 'low' }
    const { records, clear } = launchSyncHarness('antigravity', initial, (p) => {
      if (p.sessionId === 'unavailable') {
        return { ...listing('retired'), unavailable: { reason: 'cliMissing' } }
      }
      return p.verifiedOnly === 'launch' ? { origin: 'unknown' } : listing('retired')
    })
    records.set('unavailable', { ...records.get(firstId)!, sessionId: 'unavailable' })
    await clear()
    for (const record of records.values()) {
      expect.soft(record.options).toEqual(initial)
      expect.soft(record.pendingModelChange).toBeUndefined()
    }
  })

  it('uses only the declared effort, never the menu recommendation', async () => {
    const { records, clear } = launchSyncHarness(
      'grok',
      { model: 'old', effort: 'high' },
      ({ sessionId }) => listing('new', sessionId === firstId ? 'low' : null)
    )
    records.set('unknown', { ...records.get(firstId)!, sessionId: 'unknown' })
    await clear()
    expect(records.get(firstId)?.options).toEqual({ model: 'new', effort: 'low' })
    expect(records.get('unknown')?.options).toEqual({ model: 'new' })
  })

  it('sends the announced Codex default over the previous or resumed thread settings', async () => {
    const old = { model: 'gpt-6.2-sol', effort: 'low', serviceTier: 'default' }
    const defaults = listing('gpt-6.3-astra', 'high')
    const { records, clear } = launchSyncHarness('codex', old, () => defaults)
    await clear()
    const record = records.get(firstId)!
    expect
      .soft(record.pendingModelChange)
      .toMatchObject({ toModel: 'gpt-6.3-astra', toModelLabel: 'Default gpt-6.3-astra' })
    for (const appliedTurnOptions of [old, undefined]) {
      let request
      await startCodexTurn(
        {
          threadId: 'thread',
          options: new Map(Object.entries(old)),
          appliedTurnOptions,
          reportedOptions: old,
          dispatchEchoes: createCodexDispatchEchoes(),
          turnOpenWaits: createCodexTurnOpenWaits(),
          connection: {
            request: async (_method, params) => {
              request = params
              return { turn: { id: 'turn' } }
            }
          }
        },
        {
          clientMessageId: 'next',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
          executionOptions: record.options,
          turnOptions: record.options
        }
      )
      expect.soft(request).toMatchObject({
        model: 'gpt-6.3-astra',
        effort: 'high',
        collaborationMode: { settings: { model: 'gpt-6.3-astra', reasoning_effort: 'high' } }
      })
    }
  })

  it.each(['antigravity', 'codex', 'grok'])(
    'handles a missing default for %s',
    async (provider) => {
      const initial = { model: 'old', effort: 'low' }
      const { records, clear } = launchSyncHarness(provider, initial, (p) =>
        p.verifiedOnly === false && p.workspacePath === '/project' ? saved : { origin: 'unknown' }
      )
      records.set(firstId, { ...records.get(firstId)!, launchDirectory: '/project' })
      await clear()
      const record = records.get(firstId)!
      expect(record.options).toEqual(provider === 'grok' ? {} : initial)
      if (provider === 'grok') {
        expect(record.pendingModelChange).toMatchObject(labels)
      } else {
        expect(record.pendingModelChange).toBeUndefined()
      }
    }
  )
})
