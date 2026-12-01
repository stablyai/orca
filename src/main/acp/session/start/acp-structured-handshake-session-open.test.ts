import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { CURSOR_LAUNCH_SPEC } from '../../../cursor/cursor-acp-launch-spec'
import {
  ACP_PROTOCOL_VERSION,
  type InitializeResponse
} from '../../generated/acp-protocol.generated'
import { acpLaunchInstructions } from '../../launch/acp-instructions'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { applyAcpSessionOption, syncAcpResumeCursor } from '../../options/acp-session-option-write'
import { setupAcpSession, type AcpSessionStartOptions } from '../../protocol/acp-session-setup'
import { AcpAgentError } from '../../transport/acp-errors'
import { initializeAcpStructuredSession } from './acp-structured-handshake'
import { FakeAcpChild } from '../../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../../process/testing/acp-scripted-agent.test-support'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import type { AcpStructuredChild } from '../children/acp-structured-child'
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

async function readRules(cwd: string): Promise<string[]> {
  const dir = join(cwd, '.cursor', 'rules')
  const names = await readdir(dir).catch(() => [])
  return Promise.all(names.map((name) => readFile(join(dir, name), 'utf8')))
}

/** Opens a Cursor chat against a stub agent that, like cursor-agent, reads the folder's rules when a
 *  session opens; the stub then exits, ending the start right after the open. */
async function openCursorChat(
  resumeSessionId: string | null,
  poisoned?: { has: (id: string) => boolean; clear: (id: string) => void }
) {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-cursor-open-'))
  const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-cursor-data-'))
  folders.push(cwd, dataDirectory)
  const instructions = await acpLaunchInstructions(CURSOR_LAUNCH_SPEC, dataDirectory, {
    sessionId: 'chat-1',
    text: 'Standing instructions for this chat',
    env: {},
    cwd
  })
  const opens: { method: 'session/new' | 'session/load'; rules: string[] }[] = []
  let exited = false
  const connection = {
    get exited() {
      return exited
    },
    closed: false,
    stderrTail: () => '',
    initialize: async () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }),
    start: async (params: { sessionId?: string }, accept: (started: unknown) => void) => {
      opens.push({
        method: params.sessionId ? 'session/load' : 'session/new',
        rules: await readRules(cwd)
      })
      const started = {
        kind: params.sessionId ? 'loaded' : 'new',
        sessionId: 'cursor-session',
        response: {}
      }
      accept(started)
      exited = !poisoned
      return started
    }
  }
  const launch = {
    spec: CURSOR_LAUNCH_SPEC,
    cwd,
    env: {},
    ...instructions,
    resume: resumeSessionId
      ? { sessionId: resumeSessionId, key: 'k', mayBeUnsaved: async () => false, lossKeys: [] }
      : undefined
  }
  const lane = {
    dispose: () => {},
    apply: () => {},
    translator: { finishLoad: () => {}, contextModels: () => [] }
  }
  const input = {
    acquire: { identity: { sessionId: 'chat-1' }, fence: 1 },
    signal: new AbortController().signal,
    deps: { now: () => 42 },
    launch,
    connection,
    options: new AcpStructuredOptions(),
    prompts: { withdrawAll: () => {} },
    child: {
      ended: false,
      closeRequested: false,
      journalClosed: null,
      connection,
      spec: launch.spec
    },
    abandoned: () => false,
    lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
    onSettled: () => {},
    onSessionLost: () => {},
    poisoned
  }
  const started = initializeAcpStructuredSession(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start ends right after the open, so only the members above are read.
    input as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
  )
  const opened = poisoned ? await started : null
  if (!poisoned) {
    await expect(started).rejects.toThrow('closed while starting')
  }
  return { opens, opened, rulesAfter: await readRules(cwd), dotCursor: await readdir(cwd) }
}

describe('a Cursor chat open', () => {
  it('places the standing instructions rule for a reopen and removes it afterwards', async () => {
    const { opens, rulesAfter, dotCursor } = await openCursorChat('cursor-session')
    expect(opens).toHaveLength(1)
    expect(opens[0].method).toBe('session/load')
    expect(opens[0].rules).toHaveLength(1)
    expect(opens[0].rules[0]).toContain('alwaysApply: true')
    expect(opens[0].rules[0]).toContain('Standing instructions for this chat')
    expect(rulesAfter).toEqual([])
    expect(dotCursor).toEqual([])
  })

  it('places it for a new session the same way', async () => {
    const { opens, rulesAfter, dotCursor } = await openCursorChat(null)
    expect(opens.map((open) => [open.method, open.rules.length])).toEqual([['session/new', 1]])
    expect(rulesAfter).toEqual([])
    expect(dotCursor).toEqual([])
  })

  it('replaces a poisoned saved session with session/new and clears its poisoned mark', async () => {
    const ids = new Set(['poisoned-sid'])
    const { opens, opened } = await openCursorChat('poisoned-sid', {
      has: (id) => ids.has(id),
      clear: (id) => void ids.delete(id)
    })
    expect(opens.map((open) => open.method)).toEqual(['session/new'])
    expect(ids.has('poisoned-sid')).toBe(false)
    expect(opened?.link).toMatchObject({
      origin: 'created',
      replaces: { key: 'k', reason: 'restore-failed', replacedAt: 42 }
    })
  })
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
      resume: {
        sessionId: nativeId,
        key: 'earlier-key',
        cursor: input.cursor ?? '{"v":1,"auth":"agy-login","model":"gemini-4-carbon"}',
        ...(input.durablePoisoned ? { poisoned: true } : {}),
        mayBeUnsaved: async () => false,
        lossKeys: input.lossKeys ?? []
      }
    },
    connection,
    options,
    prompts: { withdrawAll: () => {} },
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
  it('abandons a resume whose catalog lost the recorded model even when currentModelId is offered', async () => {
    const { link, frames } = await openAntigravityChat({
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-carbon-medium"}',
      currentModelId: 'gemini-4-neon-high'
    })
    expect(frames.map(({ method }) => method)).toEqual([
      'initialize',
      'session/resume',
      'session/new',
      'session/prompt'
    ])
    expect(frames.at(-1)?.params).toMatchObject({ sessionId: 'replacement-session' })
    expect(link).toMatchObject({
      handle: {
        nativeId: 'replacement-session',
        resumeCursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high"}'
      },
      replaces: { key: 'earlier-key', reason: 'backend-changed' }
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

        const reopened = await openAntigravityChat({ durablePoisoned })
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
    const replaced = await openAntigravityChat({ poisoned: true })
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

  it('preserves replacedBackend across reopen so a stale unavailable model stays skipped', async () => {
    const { options } = await openAntigravityChat({
      currentModelId: 'gemini-4-neon-high',
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high"}',
      lossKeys: [{ key: 'prior-key', reason: 'backend-changed' }]
    })
    expect(options.replacedBackend).toBe(true)
    const writes: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options.
    const session = { spec: ANTIGRAVITY_LAUNCH_SPEC, options } as unknown as AcpStructuredSession
    await expect(
      applyAcpMessageOptions(
        session,
        { model: 'gemini-4-carbon' },
        async (k, v) => void writes.push(`${k}=${v}`),
        () => true
      )
    ).resolves.toBe(true)
    expect(writes).toEqual([])
  })
})

describe('pre-session authenticate failure on reopen', () => {
  async function reopenAntigravityWithApiKey(options: {
    authMethods?: InitializeResponse['authMethods']
    kept?: boolean
    cursor?: string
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
      antigravityChatAuth: { method: 'gemini-api-key' as const },
      resume: {
        sessionId: 'saved-conv-1',
        key: 'k',
        ...(options.cursor ? { cursor: options.cursor } : {}),
        mayBeUnsaved: async () => false,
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
      prompts: { withdrawAll: () => {} },
      child: {
        ended: false,
        closeRequested: false,
        journalClosed: null,
        connection,
        spec: launch.spec,
        permissionModes: launch.spec.permissionModeConfig?.values
      },
      abandoned: () => false,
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
      replaces: { key: 'k', reason: 'restore-failed', replacedAt: 42 }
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

  it('syncs resumeCursor.model on mid-session model/effort switch so cold resume keeps B when A leaves catalog', async () => {
    const persisted: string[] = []
    const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    options.adoptSession(
      {
        models: {
          currentModelId: 'gemini-4-carbon-medium',
          availableModels: [
            { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
            { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
            { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }
          ]
        },
        configOptions: [
          {
            id: 'model',
            category: 'model',
            name: 'Model',
            type: 'select',
            currentValue: 'gemini-4-carbon',
            options: [
              { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
              { value: 'gemini-4-neon', name: 'Gemini 4 Neon' }
            ]
          },
          {
            id: 'thought_level',
            category: 'thought_level',
            name: 'Thought Level',
            type: 'select',
            currentValue: 'medium',
            options: [
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' }
            ]
          }
        ]
      },
      'new'
    )
    const session = {
      sessionId: 'chat-sync',
      fence: 1,
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      options,
      lane: { translator: { providerSessionId: 'native-sync' } },
      resumeCursor: '{"v":1,"auth":"agy-login","model":"gemini-4-carbon-medium"}',
      persistedResumeCursor: '{"v":1,"auth":"agy-login","model":"gemini-4-carbon-medium"}',
      connection: {
        setConfigOption: async (configId: string, value: string) => ({
          configOptions: options.configOptions.map((opt) =>
            opt.id === configId && opt.type === 'select' ? { ...opt, currentValue: value } : opt
          )
        }),
        setModel: async () => ({})
      },
      syncResumeCursor: () => {}
    }
    session.syncResumeCursor = () =>
      syncAcpResumeCursor(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: syncAcpResumeCursor reads only these fields.
        session as unknown as Parameters<typeof syncAcpResumeCursor>[0],
        {
          persistResumePoint: async ({ handle }) => {
            if (handle.resumeCursor) {
              persisted.push(handle.resumeCursor)
            }
          }
        }
      )

    await applyAcpSessionOption(
      session,
      { key: 'model', value: 'gemini-4-neon' },
      { agent: 'antigravity', timeoutMs: 5_000 }
    )
    await applyAcpSessionOption(
      session,
      { key: 'effort', value: 'high' },
      { agent: 'antigravity', timeoutMs: 5_000 }
    )
    await (session as { resumeCursorWrite?: Promise<void> }).resumeCursorWrite

    expect(persisted).toEqual([
      '{"v":1,"auth":"agy-login","model":"gemini-4-neon-medium"}',
      '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high"}'
    ])

    // Cold resume after catalog drops gemini-4-carbon-medium keeps gemini-4-neon-high without replacing.
    const reopened = await openAntigravityChat({
      cursor: persisted.at(-1),
      currentModelId: 'gemini-4-neon-high'
    })
    expect(reopened.frames.map(({ method }) => method)).toEqual([
      'initialize',
      'session/resume',
      'session/prompt'
    ])
    expect(reopened.link?.replaces).toBeUndefined()
    expect(reopened.link?.handle.resumeCursor).toBe(
      '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high"}'
    )
  })

  it('drains pending resumeCursorWrite on close and uses monotonic revisions so older failures cannot roll back newer selections', async () => {
    const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    options.adoptSession(
      {
        models: {
          currentModelId: 'model-a',
          availableModels: [
            { modelId: 'model-a', name: 'A' },
            { modelId: 'model-b', name: 'B' },
            { modelId: 'model-c', name: 'C' }
          ]
        }
      },
      'new'
    )
    const gates: Array<{
      cursor: string
      resolve: () => void
      reject: (error: Error) => void
    }> = []
    const persisted: string[] = []
    const child = {
      sessionId: 'chat-drain',
      fence: 1,
      acquisitionGeneration: 'gen-1',
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      options,
      lane: {
        translator: { providerSessionId: 'native-drain' },
        flush: () => {}
      },
      turns: { steerCancel: { clear: () => {} }, running: false },
      connection: { close: async () => true, stderrTail: () => '' },
      ended: false,
      closeRequested: false,
      failureClose: null,
      journalClosed: null,
      exitObservedAt: null,
      dispose: () => {},
      resumeCursor: '{"v":1,"auth":"agy-login","model":"model-a"}',
      persistedResumeCursor: '{"v":1,"auth":"agy-login","model":"model-a"}',
      resumeCursorWriteRevision: 0,
      resumeCursorWrite: undefined as Promise<void> | undefined
    }
    const deps = {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      stopGraceMs: 10,
      persistResumePoint: ({ handle }: { handle: { resumeCursor?: string } }) =>
        new Promise<void>((resolve, reject) => {
          gates.push({
            cursor: handle.resumeCursor ?? '',
            resolve: () => {
              if (handle.resumeCursor) {
                persisted.push(handle.resumeCursor)
              }
              resolve()
            },
            reject
          })
        })
    }

    // Switch B -> C -> B while the first B write is in flight, then reject the first B write.
    options.adoptModel('model-b')
    syncAcpResumeCursor(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only cursor sync fields are read.
      child as unknown as Parameters<typeof syncAcpResumeCursor>[0],
      deps
    )
    options.adoptModel('model-c')
    syncAcpResumeCursor(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only cursor sync fields are read.
      child as unknown as Parameters<typeof syncAcpResumeCursor>[0],
      deps
    )
    options.adoptModel('model-b')
    syncAcpResumeCursor(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only cursor sync fields are read.
      child as unknown as Parameters<typeof syncAcpResumeCursor>[0],
      deps
    )

    const children = new AcpStructuredChildren(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopSession only reads these deps.
      deps as unknown as ConstructorParameters<typeof AcpStructuredChildren>[0]
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopSession reads these child fields.
    children.sessions.set(child.sessionId, child as unknown as AcpStructuredSession)
    const closing = children.close(child.sessionId, true)

    await Promise.resolve()
    expect(gates).toHaveLength(1)
    expect(gates[0]!.cursor).toContain('"model":"model-b"')
    // Reject the stale first B write: monotonic revision prevents rolling back the newer B selection to A.
    gates[0]!.reject(new Error('transient store error'))
    await Promise.resolve()
    await Promise.resolve()
    expect(child.resumeCursor).toBe('{"v":1,"auth":"agy-login","model":"model-b"}')

    expect(gates).toHaveLength(2)
    expect(gates[1]!.cursor).toContain('"model":"model-c"')
    gates[1]!.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(gates).toHaveLength(3)
    expect(gates[2]!.cursor).toContain('"model":"model-b"')
    gates[2]!.resolve()

    await closing
    expect(persisted).toEqual([
      '{"v":1,"auth":"agy-login","model":"model-c"}',
      '{"v":1,"auth":"agy-login","model":"model-b"}'
    ])
    expect(child.resumeCursor).toBe('{"v":1,"auth":"agy-login","model":"model-b"}')
  })

  it('preserves newer model B across kept-agent reattachment instead of overwriting with stale startup A', async () => {
    const startupResponse = {
      sessionId: 'kept-session',
      models: {
        currentModelId: 'model-a',
        availableModels: [
          { modelId: 'model-a', name: 'A' },
          { modelId: 'model-b', name: 'B' }
        ]
      }
    }
    const runKeptReattach = async (opts: { persistedCursor: string; replayModelB: boolean }) => {
      const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
      const connection = {
        kept: {},
        exited: false,
        closed: false,
        stderrTail: () => '',
        initialize: async () => ({ protocolVersion: 1, authMethods: [] }),
        start: async (
          _params: unknown,
          onAccepted?: (accepted: { kind: 'loaded'; sessionId: string; response: typeof startupResponse }) => void
        ) => {
          const accepted = { kind: 'loaded' as const, sessionId: 'kept-session', response: startupResponse }
          onAccepted?.(accepted)
          if (opts.replayModelB) {
            options.adoptModel('model-b')
          }
          return accepted
        }
      }
      const lane = {
        dispose: () => {},
        apply: () => {},
        translator: {
          providerSessionId: 'kept-session',
          finishLoad: () => {},
          contextModels: () => []
        }
      }
      const launch = {
        spec: ANTIGRAVITY_LAUNCH_SPEC,
        cwd: '/tmp',
        env: {},
        resume: {
          sessionId: 'kept-session',
          key: 'k',
          cwd: '/tmp',
          cursor: opts.persistedCursor,
          lossKeys: []
        }
      }
      const opened = await initializeAcpStructuredSession(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only handshake-read members are exercised.
        {
          acquire: { identity: { sessionId: 'chat-kept' }, fence: 2, permissionMode: 'own' },
          signal: new AbortController().signal,
          deps: { now: () => 42 },
          generation: 'gen-2',
          launch,
          connection,
          options,
          prompts: { withdrawAll: () => {} },
          child: {
            sessionId: 'chat-kept',
            fence: 2,
            ended: false,
            closeRequested: false,
            journalClosed: null,
            connection,
            spec: ANTIGRAVITY_LAUNCH_SPEC,
            permissionModes: ANTIGRAVITY_LAUNCH_SPEC.permissionModeConfig?.values
          },
          abandoned: () => false,
          lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
          onSettled: () => {},
          onSessionLost: () => {}
        } as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
      )
      return opened.link.handle.resumeCursor
    }

    // Case 1: relay replays B over stale startup A and stale persisted A -> records B.
    expect(
      await runKeptReattach({
        persistedCursor: '{"v":1,"auth":"agy-login","model":"model-a"}',
        replayModelB: true
      })
    ).toBe('{"v":1,"auth":"agy-login","model":"model-b"}')

    // Case 2: persisted cursor already has B while startup response still has A -> preserves B.
    expect(
      await runKeptReattach({
        persistedCursor: '{"v":1,"auth":"agy-login","model":"model-b"}',
        replayModelB: false
      })
    ).toBe('{"v":1,"auth":"agy-login","model":"model-b"}')
  })
})
