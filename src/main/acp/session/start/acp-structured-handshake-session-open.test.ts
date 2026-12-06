import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { antigravityChatSignIn } from '../../../antigravity/antigravity-chat-account'
import { noteAgyLoginChanged } from '../../../antigravity/antigravity-chat-route'
import type { AntigravityChatAuthConfig } from '../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import {
  ACP_PROTOCOL_VERSION,
  type InitializeResponse
} from '../../generated/acp-protocol.generated'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { setupAcpSession, type AcpSessionStartOptions } from '../../protocol/acp-session-setup'
import { AcpAgentError } from '../../transport/acp-errors'
import { AgentSessionStartFailure } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { initializeAcpStructuredSession } from './acp-structured-handshake'
import { openAntigravityChat } from './acp-antigravity-chat-open.test-support'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import type { AcpStructuredSession } from '../acp-structured-session-contract'
import { applyAcpMessageOptions } from '../../turns/acp-message-execution-options'
import { AcpStructuredChildren } from '../children/acp-structured-child-lifecycle'
import { acpPoisonedSessionItemId } from './acp-session-reopen-failure'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { AgentSessionJournal } from '../../../native-chat/agent-session-journal/journal-store'
import { savedItemRecorded } from '../../../native-chat/agent-session-journal/journal-provider-turn-saved'
import { createDeferredStructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { providerTimelineSink } from '../../../native-chat/agent-session-timeline/provider-timeline-plan'

const folders: string[] = []
afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('an Antigravity chat open', () => {
  it('abandons a resume whose catalog lost the recorded model and fails with modelUnavailable instead of running the replacement default', async () => {
    const failure = await openAntigravityChat({
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-carbon-medium","mcp":[]}',
      currentModelId: 'gemini-4-neon-high'
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AgentSessionStartFailure)
    if (!(failure instanceof AgentSessionStartFailure)) {
      throw new Error('expected AgentSessionStartFailure')
    }
    expect(failure.retry).toBe('never')
    expect(failure.fact).toEqual({
      kind: 'modelUnavailable',
      detail: { text: 'gemini-4-carbon-medium', audience: 'log' }
    })
  })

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

  it('retires a resumed corrupted conversation without retiring its fresh replacement on the same failure', async () => {
    const resumed = await openAntigravityChat({ modelOffered: true })
    expect(resumed.lost).toHaveLength(1)
    expect(ANTIGRAVITY_LAUNCH_SPEC.dialect.replacesPoisonedSession?.(resumed.lost[0]!)).toBe(true)
    const replaced = await openAntigravityChat({ poisoned: true, modelOffered: true })
    expect(replaced.link?.replaces?.reason).toBe('poisoned')
    expect(replaced.lost).toEqual([])
    expect(replaced.acceptsRequests).toBe(true)
    expect(replaced.frames.map(({ method }) => method)).toEqual([
      'initialize',
      'session/new',
      'session/prompt'
    ])
  })

  it('rejects a replacement that reuses the old native ID', async () => {
    await expect(openAntigravityChat({ returnOldId: true })).rejects.toThrow(
      'ACP agent reused the previous session ID'
    )
  })

  it('preserves replacedBackend across reopen only for mcp-servers-changed, not backend-changed', async () => {
    const mcp = await openAntigravityChat({
      currentModelId: 'gemini-4-neon-high',
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high","mcp":[]}',
      lossKeys: [{ key: 'prior-key', reason: 'mcp-servers-changed' }]
    })
    expect(mcp.options.replacedBackend).toBe(true)
    const writes: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options.
    const session = {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      options: mcp.options
    } as unknown as AcpStructuredSession
    await expect(
      applyAcpMessageOptions(
        session,
        { model: 'gemini-4-carbon' },
        async (k, v) => void writes.push(`${k}=${v}`),
        () => true
      )
    ).resolves.toBe(true)
    expect(writes).toEqual([])

    const backend = await openAntigravityChat({
      currentModelId: 'gemini-4-neon-high',
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high","mcp":[]}',
      lossKeys: [{ key: 'prior-key', reason: 'backend-changed' }]
    })
    expect(backend.options.replacedBackend).toBe(false)
  })

  it('replaces a resumed session with mcp-servers-changed, preserves listed models, and drops models absent from the replacement catalog', async () => {
    const listed = await openAntigravityChat({
      modelOffered: true,
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-carbon"}',
      botScopedMcp: true,
      mcpServers: [{ name: 'correspondence_a1b2c3d4', command: 'node', args: [], env: [] }]
    })
    expect(listed.frames.map(({ method }) => method)).toEqual([
      'initialize',
      'session/new',
      'session/prompt'
    ])
    expect(listed.link?.replaces).toMatchObject({
      key: 'earlier-key',
      reason: 'mcp-servers-changed'
    })
    expect(JSON.parse(listed.link?.handle.resumeCursor ?? '{}')).toMatchObject({
      v: 1,
      auth: 'agy-login',
      mcp: [expect.stringMatching(/^[0-9a-f]{12}$/)]
    })
    // A saved model that is still offered on the replacement catalog stays applied; one that left is dropped.
    const listedWrites: string[] = []
    await applyAcpMessageOptions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options.
      { spec: ANTIGRAVITY_LAUNCH_SPEC, options: listed.options } as unknown as AcpStructuredSession,
      { model: 'gemini-4-carbon' },
      async (k, v) => void listedWrites.push(`${k}=${v}`),
      () => true
    )
    expect(listedWrites).toEqual(['model=gemini-4-carbon'])

    const unavailable = await openAntigravityChat({
      modelOffered: false,
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-carbon"}',
      botScopedMcp: true,
      mcpServers: [{ name: 'correspondence_a1b2c3d4', command: 'node', args: [], env: [] }]
    })
    const unavailableWrites: string[] = []
    await applyAcpMessageOptions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options.
      {
        spec: ANTIGRAVITY_LAUNCH_SPEC,
        options: unavailable.options
      } as unknown as AcpStructuredSession,
      { model: 'gemini-4-carbon' },
      async (k, v) => void unavailableWrites.push(`${k}=${v}`),
      () => true
    )
    expect(unavailableWrites).toEqual([])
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

  it('fails without triggering session/new takeover when pre-session authenticate rejects once', async () => {
    let authAttempts = 0
    const { result, calls, warnings } = await reopenAntigravityWithApiKey({
      request: async (method) => {
        if (method === 'authenticate') {
          authAttempts += 1
          if (authAttempts === 1) {
            throw new AcpAgentError(-32603, 'API key validation failed')
          }
          return {}
        }
        return { sessionId: 'replacement-conv' }
      }
    })
    await expect(result).rejects.toThrow('API key validation failed')
    expect(calls).toEqual(['authenticate'])
    expect(warnings).toEqual([])
  })

  it('fails without triggering session/new takeover when the required auth method is not advertised', async () => {
    const { result, calls, warnings } = await reopenAntigravityWithApiKey({
      authMethods: [{ id: 'oauth-personal', name: 'Google' }],
      request: async () => ({ sessionId: 'replacement-conv' })
    })
    await expect(result).rejects.toThrow('Antigravity does not support the selected account type')
    expect(calls).toEqual([])
    expect(warnings).toEqual([])
  })

  it('still replaces the saved session when pre-session authenticate succeeds and session/resume fails', async () => {
    const { result, calls } = await reopenAntigravityWithApiKey({
      request: async (method) => {
        if (method === 'authenticate') {
          return {}
        }
        if (method === 'session/resume') {
          throw new AcpAgentError(-32002, 'Conversation not found')
        }
        return { sessionId: 'replacement-conv' }
      }
    })
    const opened = await result
    expect(calls).toEqual(['authenticate', 'session/resume', 'authenticate', 'session/new'])
    expect(opened.link).toMatchObject({
      origin: 'created',
      handle: { nativeId: 'replacement-conv' },
      replaces: { key: 'k', reason: 'restore-failed-catch-up', replacedAt: 42 }
    })
  })

  it('applies authMethodId on pre-upgrade kept chats without a cursor and suppresses it when a cursor exists', async () => {
    const preUpgrade = await reopenAntigravityWithApiKey({
      kept: true,
      request: async () => ({})
    })
    await preUpgrade.result
    expect(preUpgrade.calls).toEqual(['authenticate', 'session/resume'])

    const tracked = await reopenAntigravityWithApiKey({
      kept: true,
      cursor: '{"v":1,"auth":"agy-login"}',
      request: async () => ({})
    })
    await tracked.result
    expect(tracked.calls).toEqual(['session/resume'])
  })

  it('goes straight to restore-failed-catch-up replacement without calling session/load when session/resume fails', async () => {
    const { result, calls } = await reopenAntigravityWithApiKey({
      request: async (method) => {
        if (method === 'session/resume') {
          throw new AcpAgentError(
            -32603,
            'Failed to read session saved-conv-1; retry, or load it with session/load'
          )
        }
        return method === 'session/new' ? { sessionId: 'replacement-conv' } : {}
      }
    })
    const replaced = await result
    expect(calls).toEqual(['authenticate', 'session/resume', 'authenticate', 'session/new'])
    expect(replaced.link).toMatchObject({
      origin: 'created',
      handle: { nativeId: 'replacement-conv' },
      replaces: { key: 'k', reason: 'restore-failed-catch-up', replacedAt: 42 }
    })
  })

  it('clears stale signedOut Antigravity auth state once a Google-login session handshake succeeds', async () => {
    antigravityChatSignIn.set({ auth: 'signedOut', flow: null })
    try {
      const opened = await reopenAntigravityWithApiKey({
        antigravityChatAuth: { method: 'oauth-personal' },
        request: async () => ({})
      })
      await opened.result
      expect(antigravityChatSignIn.get().value).toEqual({ auth: 'signedIn', flow: null })
    } finally {
      noteAgyLoginChanged()
      antigravityChatSignIn.set({ auth: 'unknown', flow: null })
    }
  })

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
        return method === 'session/new' ? { sessionId: 'replacement-conv' } : {}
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
      request: async (method) => (method === 'session/new' ? { sessionId: 'replacement-conv' } : {})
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
      request: async (method) => (method === 'session/new' ? { sessionId: 'replacement-conv' } : {})
    })
    await poisonedReplace.result
    expect(commitPoisoned).not.toHaveBeenCalled()
    expect(discardPoisoned).toHaveBeenCalledOnce()

    const commitOk = vi.fn(async () => undefined)
    const discardOk = vi.fn(async () => undefined)
    const ok = await reopenAntigravityWithApiKey({
      commitSessionMigration: commitOk,
      discardSessionMigration: discardOk,
      request: async () => ({})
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
