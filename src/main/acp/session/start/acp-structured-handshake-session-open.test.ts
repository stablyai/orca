import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/acp/antigravity-acp-launch-spec'
import type { AntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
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
import type { AcpStructuredChild } from '../children/acp-structured-child'
import type { AcpStructuredSession } from '../acp-structured-session-contract'
import { AcpStructuredChildren } from '../children/acp-structured-child-lifecycle'
import { acpPoisonedSessionItemId } from './acp-session-reopen-failure'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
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
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

const folders: string[] = []
afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function openAntigravityChat(
  input: {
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
  const availableModels = [{ modelId: available, name: available }]
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {} } }
    })
  )
  agent.on('session/resume', (frame) =>
    agent.reply(frame, {
      models: { currentModelId: input.currentModelId ?? savedModel, availableModels }
    })
  )
  agent.on('session/new', (frame) =>
    agent.reply(frame, {
      sessionId: providerSessionId,
      models: { currentModelId: available, availableModels }
    })
  )
  agent.on('session/prompt', (frame) =>
    agent.fail(frame, -32603, 'Internal error', {
      details: 'INVALID_ARGUMENT (code 400): Corrupted thought signature'
    })
  )
  const connection = new FakeAcpChild({ command: 'agy', args: [], cwd, env: {} }, {}, agent)
  const lost: Error[] = []
  const poison = new Set(input.poisoned ? [nativeId] : [])
  const child = { ended: false, closeRequested: false, journalClosed: null, connection, spec }
  const options = new AcpStructuredOptions()
  let lane: AcpStructuredLane | undefined
  const clear = () => {
    lane?.dispose()
    lane = undefined
  }
  const start = {
    acquire: { identity: { sessionId: 'chat-1' }, fence: 2, permissionMode: 'own' },
    signal: new AbortController().signal,
    deps: { now: () => 42 },
    launch: {
      spec,
      cwd,
      env: {},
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
    const turns = (child as unknown as AcpStructuredChild).turns!
    turns.dispatch(
      { clientMessageId: 'send-1', requestedAt: 42, prompt: [{ type: 'text', text: 'Continue' }] },
      'cancel'
    )
    await turns.whenIdle()
    return {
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
        ...(options.cursor ? { cursor: options.cursor } : {}),
        mayBeUnsaved: options.mayBeUnsaved ?? (async () => false),
        lossKeys: []
      }
    }
    const lane = {
      dispose: () => {},
      apply: () => {},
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
    return { result, calls, warnings }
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
})

describe('clearing a pinned bot model', () => {
  function launchSyncHarness(
    provider: string,
    initialOptions: Record<string, string>,
    savedModels:
      | { origin: 'unknown' }
      | {
          origin: 'probe'
          models: {
            id: string
            label: string
            isDefault: boolean
            efforts: readonly { value: string; label: string }[]
          }[]
        }
  ) {
    const records = new Map<string, AgentSessionRecord>([
      [
        'chat-1',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the launch-options fields are read by this test.
        {
          sessionId: 'chat-1',
          provider,
          accountHome: { variable: 'GEMINI_HOME', path: '/fixture/home' },
          location: { executionHostId: 'local', workspaceId: 'ws-1', wslDistro: null },
          launchDirectory: '/fixture/ws',
          lease: { runtimeFence: 2, claimStatus: 'released', ownerProcess: null },
          options: { ...initialOptions },
          updatedAt: 1
        } as unknown as AgentSessionRecord
      ]
    ])
    const definition = acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC)
    const store = {
      deletedChats: { hasSession: () => false },
      isSessionUnreadable: () => false,
      getRecord: (id: string) => records.get(id) ?? null,
      replaceSessionOptions: async (
        replacement: Parameters<typeof replaceAgentSessionRecordOptions>[1]
      ) => {
        const next = replaceAgentSessionRecordOptions(
          records.get(replacement.sessionId)!,
          replacement
        )
        records.set(replacement.sessionId, next)
        return next
      },
      replaceAtRestOptions: async (
        batch: Parameters<typeof replaceAtRestAgentSessionOptionsBatch>[1]
      ) => replaceAtRestAgentSessionOptionsBatch(records, batch)
    }
    const context = {
      deps: {
        store,
        adapter: {},
        agents: { definition: () => definition },
        logger: { warn: () => {}, error: () => {} },
        modelCatalog: { read: async () => savedModels }
      },
      sessions: new Map(),
      startFlights: new Map(),
      serialize: <T>(_id: string, fn: () => Promise<T>) => fn(),
      now: () => 42,
      publish: () => {},
      publishRecordNotes: () => {}
    }
    return {
      records,
      clear: () =>
        applyStructuredAgentSessionLaunchOptionsBatch(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host context for launch-options sync.
          context as unknown as Parameters<typeof applyStructuredAgentSessionLaunchOptionsBatch>[0],
          ['chat-1'],
          {
            provider,
            options: {},
            previousOptions: { ...initialOptions },
            changedBy: { at: 42, via: 'settings' }
          }
        )
    }
  }

  async function resumeAndPromptAntigravity(persistedOptions: Record<string, string>) {
    const spec = ANTIGRAVITY_LAUNCH_SPEC
    const agent = new AcpScriptedAgent()
    const cwd = tmpdir()
    const availableModels = [
      { modelId: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
      { modelId: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }
    ]
    let activeModel = 'gemini-2.5-pro'
    let promptModel: string | undefined
    agent.on('initialize', (frame) =>
      agent.reply(frame, {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } }
      })
    )
    agent.on('session/resume', (frame) => {
      activeModel = 'gemini-2.5-pro'
      agent.reply(frame, { models: { currentModelId: activeModel, availableModels } })
    })
    agent.on('session/set_model', (frame) => {
      activeModel = (frame.params as { modelId: string }).modelId
      agent.reply(frame, {})
    })
    agent.on('session/prompt', (frame) => {
      promptModel = activeModel
      agent.reply(frame, { stopReason: 'end_turn' })
    })
    const connection = new FakeAcpChild({ command: 'agy', args: [], cwd, env: {} }, {}, agent)
    const options = new AcpStructuredOptions(spec.dialect)
    const child = {
      sessionId: 'chat-1',
      fence: 2,
      ended: false,
      closeRequested: false,
      journalClosed: null,
      connection,
      spec,
      options
    }
    let lane: AcpStructuredLane | undefined
    const clearLane = () => {
      lane?.dispose()
      lane = undefined
    }
    const signal = new AbortController().signal
    try {
      await initializeAcpStructuredSession(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: in-memory handshake fixture.
        {
          acquire: {
            identity: { sessionId: 'chat-1' },
            fence: 2,
            permissionMode: 'own',
            options: persistedOptions
          },
          signal,
          deps: { now: () => 42 },
          launch: {
            spec,
            cwd,
            env: {},
            intendedOptions: persistedOptions,
            resume: {
              sessionId: 'earlier-session',
              key: 'earlier-key',
              cursor: '{"v":1,"auth":"agy-login","model":"gemini-2.5-flash","mcp":[]}',
              mayBeUnsaved: async () => false,
              lossKeys: []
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
            clear: clearLane,
            finishLoad: () => null
          },
          onSettled: () => {},
          onSessionLost: () => {},
          poisoned: { has: () => false, clear: () => {} }
        } as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handshake populates turns on child.
      const session = child as unknown as AcpStructuredSession
      const bound = { agent: spec.agent, timeoutMs: 5_000, signal }
      await prepareAcpMessageOptions(
        session,
        persistedOptions,
        (key, value) => applyAcpSessionOption(session, { key, value }, bound),
        () => true,
        signal
      )
      session.turns!.dispatch(
        { clientMessageId: 'send-1', requestedAt: 42, prompt: [{ type: 'text', text: 'Next' }] },
        'cancel'
      )
      await session.turns!.whenIdle()
      return promptModel
    } finally {
      clearLane()
      agent.close()
    }
  }

  it('runs the announced default after clearing a pinned Antigravity model, and keeps Flash without a clear', async () => {
    const saved = {
      origin: 'probe' as const,
      models: [
        { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', isDefault: false, efforts: [] },
        { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', isDefault: true, efforts: [] }
      ]
    }
    const cleared = launchSyncHarness('antigravity', { model: 'gemini-2.5-flash' }, saved)
    await cleared.clear()
    const clearedRecord = cleared.records.get('chat-1')!
    expect(await resumeAndPromptAntigravity(clearedRecord.options ?? {})).toBe('gemini-2.5-pro')
    expect(clearedRecord.pendingModelChange).toMatchObject({
      fromModel: 'gemini-2.5-flash',
      toModel: 'gemini-2.5-pro',
      toModelLabel: 'Gemini 2.5 Pro'
    })

    const untouched = launchSyncHarness('antigravity', { model: 'gemini-2.5-flash' }, saved)
    expect(await resumeAndPromptAntigravity(untouched.records.get('chat-1')!.options ?? {})).toBe(
      'gemini-2.5-flash'
    )
  })

  it.each([
    {
      provider: 'antigravity',
      initial: { model: 'gemini-2.5-flash', effort: 'low' },
      expectedOptions: { model: 'gemini-2.5-flash', effort: 'low' },
      expectsNotice: false
    },
    {
      provider: 'grok',
      initial: { model: 'grok-3', effort: 'low' },
      expectedOptions: {},
      expectsNotice: true
    }
  ] as const)(
    'with no saved default row, $provider ends with $expectedOptions and notice=$expectsNotice',
    async ({ provider, initial, expectedOptions, expectsNotice }) => {
      const harness = launchSyncHarness(provider, { ...initial }, { origin: 'unknown' })
      await harness.clear()
      const record = harness.records.get('chat-1')!
      expect(record.options).toEqual(expectedOptions)
      expect(record.pendingModelChange !== undefined).toBe(expectsNotice)
    }
  )
})
