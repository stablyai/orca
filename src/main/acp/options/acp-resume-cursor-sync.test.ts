import { describe, expect, it } from 'vitest'
import antigravityOptionsFixture from '../fixtures/antigravity-v1.4.3-options.json'
import { appendAgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { AcpStructuredOptions } from './acp-structured-options'
import { applyAcpSessionOption } from './acp-session-option-write'
import {
  buildAcpHandshakeLink,
  completeAcpHandshakeLink,
  syncAcpResumeCursor
} from './acp-resume-cursor-sync'
import { initializeAcpStructuredSession } from '../session/start/acp-structured-handshake'
import { AcpStructuredChildren } from '../session/children/acp-structured-child-lifecycle'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('Antigravity grouped selector cold resume', () => {
  const savedModel = 'copilot/gemini-4-neon:low'
  const groupedAlias = 'gemini-4-neon-·-copilot'
  const cursor = `{"v":1,"auth":"agy-login","model":"${savedModel}","mcp":[]}`
  const makeConfig = (modelValue: string, effort: string) => [
    {
      id: 'model',
      category: 'model' as const,
      name: 'Model',
      type: 'select' as const,
      currentValue: modelValue,
      options: [{ value: groupedAlias, name: 'Gemini 4 Neon · Copilot' }]
    },
    {
      id: 'thought_level',
      category: 'thought_level' as const,
      name: 'Thought Level',
      type: 'select' as const,
      currentValue: effort,
      options: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' }
      ]
    }
  ]

  const resumeWith = async (configOptions: ReturnType<typeof makeConfig>, kept = false) => {
    const writes: string[] = []
    const response = {
      models: {
        currentModelId: savedModel,
        availableModels: [
          { modelId: savedModel, name: 'Gemini 4 Neon · Copilot (Low)' },
          { modelId: 'copilot/gemini-4-neon:high', name: 'Gemini 4 Neon · Copilot (High)' }
        ]
      },
      configOptions
    }
    const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    options.adoptSession(response)
    const connection = {
      kept: kept ? {} : null,
      exited: false,
      closed: false,
      setConfigOption: async (id: string, value: string) => {
        writes.push(`${id}=${value}`)
        return { configOptions }
      },
      setModel: async () => ({})
    }
    const result = await completeAcpHandshakeLink(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handshake reads only these launch fields.
        launch: {
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          cwd: '/tmp',
          env: {},
          resume: { sessionId: 'native-grouped', key: 'k', cursor, lossKeys: [] }
        } as unknown as Parameters<typeof completeAcpHandshakeLink>[0]['launch'],
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handshake reads only these connection members.
        connection: connection as unknown as Parameters<
          typeof completeAcpHandshakeLink
        >[0]['connection'],
        options,
        acquire: { fence: 2 },
        deps: {},
        signal: new AbortController().signal
      },
      { kind: 'resume', sessionId: 'native-grouped', response },
      null
    )
    return { result, options, writes }
  }

  it('accepts an already-active grouped model without writes and preserves the cursor on reattach', async () => {
    const { result, options, writes } = await resumeWith(makeConfig(groupedAlias, 'low'))
    expect(writes).toEqual([])
    expect(result.resumeCursor).toBe(cursor)
    expect(options.matchesNativeRestoredOption('model', savedModel)).toBe(true)

    const reattached = await resumeWith(makeConfig(groupedAlias, 'low'), true)
    expect(reattached.result.resumeCursor).toBe(cursor)
  })

  it('rejects genuine effort mismatches on both grouped and concrete resume responses', async () => {
    await expect(resumeWith(makeConfig(groupedAlias, 'high'))).rejects.toThrow(
      `antigravity did not restore the saved model ${savedModel}`
    )
    await expect(resumeWith(makeConfig(savedModel, 'high'))).rejects.toThrow(
      `antigravity did not restore the saved model ${savedModel}`
    )
  })
})

describe('mid-session ACP resumeCursor sync', () => {
  it('syncs resumeCursor.model on model and effort switches so cold resume keeps B when A leaves catalog', async () => {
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
    const session: {
      sessionId: string
      fence: number
      spec: typeof ANTIGRAVITY_LAUNCH_SPEC
      options: AcpStructuredOptions
      lane: { translator: { providerSessionId: string } }
      resumeCursor?: string
      persistedResumeCursor?: string
      resumeCursorWriteRevision?: number
      resumeCursorWrite?: Promise<void>
      connection: {
        setConfigOption: (
          configId: string,
          value: string
        ) => Promise<{ configOptions: typeof options.configOptions }>
        setModel: () => Promise<Record<string, never>>
      }
      syncResumeCursor: () => void
    } = {
      sessionId: 'chat-sync',
      fence: 1,
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      options,
      lane: { translator: { providerSessionId: 'native-sync' } },
      resumeCursor: '{"v":1,"auth":"agy-login","model":"gemini-4-carbon-medium"}',
      persistedResumeCursor: '{"v":1,"auth":"agy-login","model":"gemini-4-carbon-medium"}',
      connection: {
        setConfigOption: async (configId, value) => ({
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
    await session.resumeCursorWrite

    expect(persisted).toEqual([
      '{"v":1,"auth":"agy-login","model":"gemini-4-neon-medium"}',
      '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high"}'
    ])

    // Cold resume when catalog dropped gemini-4-carbon-medium keeps gemini-4-neon-high without replacing.
    const moved = ANTIGRAVITY_LAUNCH_SPEC.conversationBackend?.movedAfterResume?.(
      persisted.at(-1),
      {
        models: {
          currentModelId: 'gemini-4-neon-high',
          availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
        }
      }
    )
    expect(moved).toBe(false)
  })

  it('preserves colon-variant concrete model in resumeCursor on config-only sessions so cold resume succeeds', async () => {
    const persisted: string[] = []
    const configOptionsFor = (currentValue: string) => [
      {
        id: 'model',
        category: 'model',
        name: 'Model',
        type: 'select' as const,
        currentValue,
        options: [
          {
            value: 'magpie/copilot/claude-opus-4-6:low',
            name: 'magpie/copilot/claude-opus-4-6:low'
          },
          {
            value: 'magpie/copilot/claude-opus-4-6:high',
            name: 'magpie/copilot/claude-opus-4-6:high'
          }
        ]
      }
    ]
    const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    options.adoptSession(
      { configOptions: configOptionsFor('magpie/copilot/claude-opus-4-6:low') },
      'new'
    )
    const session: {
      sessionId: string
      fence: number
      spec: typeof ANTIGRAVITY_LAUNCH_SPEC
      options: AcpStructuredOptions
      lane: { translator: { providerSessionId: string } }
      resumeCursor?: string
      persistedResumeCursor?: string
      resumeCursorWriteRevision?: number
      resumeCursorWrite?: Promise<void>
      connection: {
        setConfigOption: (
          configId: string,
          value: string
        ) => Promise<{ configOptions: ReturnType<typeof configOptionsFor> }>
        setModel: () => Promise<Record<string, never>>
      }
      syncResumeCursor: () => void
    } = {
      sessionId: 'chat-colon-config-only',
      fence: 1,
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      options,
      lane: { translator: { providerSessionId: 'native-colon' } },
      resumeCursor:
        '{"v":1,"auth":"agy-login","model":"magpie/copilot/claude-opus-4-6:low","mcp":[]}',
      persistedResumeCursor:
        '{"v":1,"auth":"agy-login","model":"magpie/copilot/claude-opus-4-6:low","mcp":[]}',
      connection: {
        setConfigOption: async (_configId, value) => ({ configOptions: configOptionsFor(value) }),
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
      { key: 'effort', value: 'high' },
      { agent: 'antigravity', timeoutMs: 5_000 }
    )
    await session.resumeCursorWrite

    expect(persisted).toEqual([
      '{"v":1,"auth":"agy-login","model":"magpie/copilot/claude-opus-4-6:high","mcp":[]}'
    ])

    // Cold resume against the same config-only response keeps the provider conversation.
    const resumedResponse = {
      configOptions: configOptionsFor('magpie/copilot/claude-opus-4-6:high')
    }
    expect(
      ANTIGRAVITY_LAUNCH_SPEC.conversationBackend?.movedAfterResume?.(
        persisted.at(-1),
        resumedResponse
      )
    ).toBe(false)

    const coldOptions = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    const coldConnection = {
      exited: false,
      closed: false,
      stderrTail: () => '',
      initialize: async () => ({
        protocolVersion: 1,
        authMethods: [],
        agentCapabilities: { sessionCapabilities: { resume: {} } }
      }),
      start: async (
        params: { sessionId?: string },
        onAccepted?: (accepted: {
          kind: 'resumed' | 'new'
          sessionId: string
          response: typeof resumedResponse
        }) => void
      ) => {
        const accepted = params.sessionId
          ? {
              kind: 'resumed' as const,
              sessionId: params.sessionId,
              response: resumedResponse
            }
          : {
              kind: 'new' as const,
              sessionId: 'replacement-session',
              response: resumedResponse
            }
        onAccepted?.(accepted)
        return accepted
      }
    }
    const lane = {
      dispose: () => {},
      apply: () => {},
      translator: {
        providerSessionId: 'native-colon',
        finishLoad: () => {},
        contextModels: () => []
      }
    }
    const opened = await initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only handshake-read members are exercised.
      {
        acquire: {
          identity: { sessionId: 'chat-colon-config-only' },
          fence: 2,
          permissionMode: 'own'
        },
        signal: new AbortController().signal,
        deps: { now: () => 42 },
        generation: 'gen-2',
        launch: {
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          cwd: '/tmp',
          env: {},
          resume: {
            sessionId: 'native-colon',
            key: 'k',
            cwd: '/tmp',
            cursor: persisted.at(-1),
            lossKeys: []
          }
        },
        connection: coldConnection,
        options: coldOptions,
        prompts: { withdrawAll: () => {}, withdrawPrompt: () => {} },
        child: {
          sessionId: 'chat-colon-config-only',
          fence: 2,
          ended: false,
          closeRequested: false,
          journalClosed: null,
          connection: coldConnection,
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          permissionModes: ANTIGRAVITY_LAUNCH_SPEC.permissionModeConfig?.values
        },
        abandoned: () => false,
        lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
        onSettled: () => {},
        onSessionLost: () => {}
      } as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
    )
    expect(opened.link?.handle.nativeId).toBe('native-colon')
    expect(opened.link?.origin).toBe('resumed')
    expect(opened.link?.handle.resumeCursor).toBe(
      '{"v":1,"auth":"agy-login","model":"magpie/copilot/claude-opus-4-6:high","mcp":[]}'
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
    const gates: {
      cursor: string
      resolve: () => void
      reject: (error: Error) => void
    }[] = []
    const persisted: string[] = []
    const child: {
      sessionId: string
      fence: number
      acquisitionGeneration: string
      spec: typeof ANTIGRAVITY_LAUNCH_SPEC
      options: AcpStructuredOptions
      lane: {
        translator: { providerSessionId: string }
        openTurnId: string | null
        whenTurnLeaves: () => Promise<void>
        apply: () => void
        flush: () => void
        dispose: () => void
      }
      prompts: { clear: () => void }
      turns: {
        steerCancel: { clear: () => void }
        running: boolean
        whenIdle: () => Promise<void>
        end: () => void
        heldSends: Set<string>
      }
      connection: { close: () => Promise<boolean>; stderrTail: () => string }
      ended: boolean
      closeRequested: boolean
      failureClose: string | null
      journalClosed: string | null
      exitObservedAt: number | null
      dispose: () => void
      resumeCursor?: string
      persistedResumeCursor?: string
      resumeCursorWriteRevision?: number
      resumeCursorWrite?: Promise<void>
    } = {
      sessionId: 'chat-drain',
      fence: 1,
      acquisitionGeneration: 'gen-1',
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      options,
      lane: {
        translator: { providerSessionId: 'native-drain' },
        openTurnId: null,
        whenTurnLeaves: async () => {},
        apply: () => {},
        flush: () => {},
        dispose: () => {}
      },
      prompts: { clear: () => {} },
      turns: {
        steerCancel: { clear: () => {} },
        running: false,
        whenIdle: async () => {},
        end: () => {},
        heldSends: new Set<string>()
      },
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
      resumeCursorWrite: undefined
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

    await flush()
    expect(gates).toHaveLength(1)
    expect(gates[0]!.cursor).toContain('"model":"model-b"')
    // Reject the stale first B write: monotonic revision prevents rolling back the newer B selection to A.
    gates[0]!.reject(new Error('transient store error'))
    await flush()
    expect(child.resumeCursor).toBe('{"v":1,"auth":"agy-login","model":"model-b"}')

    expect(gates).toHaveLength(2)
    expect(gates[1]!.cursor).toContain('"model":"model-c"')
    gates[1]!.resolve()
    await flush()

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
          onAccepted?: (accepted: {
            kind: 'loaded'
            sessionId: string
            response: typeof startupResponse
          }) => void
        ) => {
          const accepted = {
            kind: 'loaded' as const,
            sessionId: 'kept-session',
            response: startupResponse
          }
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
          prompts: { withdrawAll: () => {}, withdrawPrompt: () => {} },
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
      return opened.link?.handle.resumeCursor
    }

    // Relay replays B over stale startup A and stale persisted A -> records B.
    expect(
      await runKeptReattach({
        persistedCursor: '{"v":1,"auth":"agy-login","model":"model-a"}',
        replayModelB: true
      })
    ).toBe('{"v":1,"auth":"agy-login","model":"model-b"}')

    // Persisted cursor already has B while startup response still has A -> preserves B.
    expect(
      await runKeptReattach({
        persistedCursor: '{"v":1,"auth":"agy-login","model":"model-b"}',
        replayModelB: false
      })
    ).toBe('{"v":1,"auth":"agy-login","model":"model-b"}')
  })
})

describe('buildAcpHandshakeLink linkId', () => {
  it('builds an appendable link for an opaque ACP sessionId and keeps nativeId verbatim', () => {
    const sessionId = 'acp:coder-acp:0193c8a1-2b4d-7e9f-8a12-3456789abcde'
    const { link } = buildAcpHandshakeLink({
      backend: undefined,
      kept: false,
      launch: { spec: ANTIGRAVITY_LAUNCH_SPEC, resume: null, antigravityChatAuth: undefined },
      started: { kind: 'new', sessionId, response: { sessionId } },
      options: { concreteModelId: () => undefined },
      takeover: null,
      fence: 1,
      now: 1_000
    })
    expect(link.handle.nativeId).toBe(sessionId)
    expect(appendAgentSessionProviderHandleLink([], link)).toEqual([link])
  })
})

describe('Antigravity config-only to dual-field handshake round trip', () => {
  it('preserves an active bare family or grouped alias cursor and refreshes it to the concrete ID, while replacing when drifted', async () => {
    const backend = ANTIGRAVITY_LAUNCH_SPEC.conversationBackend!
    const dualField = antigravityOptionsFixture.session as unknown as Parameters<
      typeof backend.record
    >[1]
    const configOnly = { configOptions: dualField.configOptions }
    const bareCursor = backend.record({}, configOnly)
    expect(bareCursor).toBe('{"v":1,"auth":"agy-login","model":"gemini-3.8-flash","mcp":[]}')

    // Active bare family resumes cleanly without writes and refreshes the cursor to concrete ID.
    expect(backend.movedAfterResume?.(bareCursor, dualField)).toBe(false)
    const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    options.adoptSession(dualField)
    const writes: string[] = []
    const resumed = await completeAcpHandshakeLink(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handshake reads only these launch fields.
        launch: {
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          cwd: '/tmp',
          env: {},
          resume: { sessionId: 'native-family', key: 'k', cursor: bareCursor, lossKeys: [] }
        } as unknown as Parameters<typeof completeAcpHandshakeLink>[0]['launch'],
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handshake reads only these connection members.
        connection: {
          kept: null,
          exited: false,
          closed: false,
          setConfigOption: async (id: string, value: string) => {
            writes.push(`${id}=${value}`)
            return { configOptions: dualField.configOptions }
          },
          setModel: async () => ({})
        } as unknown as Parameters<typeof completeAcpHandshakeLink>[0]['connection'],
        options,
        acquire: { fence: 2 },
        deps: {},
        signal: new AbortController().signal
      },
      { kind: 'resume', sessionId: 'native-family', response: dualField },
      null
    )
    expect(writes).toEqual([])
    expect(resumed.resumeCursor).toBe(
      '{"v":1,"auth":"agy-login","model":"gemini-3.8-flash-high","mcp":[]}'
    )

    // Drifted dual-field session routes through movedAfterResume -> replacement instead of failing handshake.
    const driftedDualField = {
      ...dualField,
      configOptions: dualField.configOptions?.map((opt) =>
        opt.id === 'model' && opt.type === 'select'
          ? { ...opt, currentValue: 'gemini-3.1-pro' }
          : opt
      )
    }
    expect(backend.movedAfterResume?.(bareCursor, driftedDualField)).toBe(true)
    expect(backend.offeredResumeModel?.(bareCursor, driftedDualField)).toBeUndefined()

    // Grouped alias saved on config-only resumes cleanly once concrete gateway variants appear.
    const groupedConfig = [
      {
        id: 'model',
        category: 'model' as const,
        name: 'Model',
        type: 'select' as const,
        currentValue: 'gemini-4-neon-·-copilot',
        options: [{ value: 'gemini-4-neon-·-copilot', name: 'Gemini 4 Neon · Copilot' }]
      },
      {
        id: 'thought_level',
        category: 'thought_level' as const,
        name: 'Thought Level',
        type: 'select' as const,
        currentValue: 'low',
        options: [{ value: 'low', name: 'Low' }]
      }
    ]
    const aliasCursor = backend.record({}, { configOptions: groupedConfig })
    expect(aliasCursor).toBe(
      '{"v":1,"auth":"agy-login","model":"gemini-4-neon-·-copilot","mcp":[]}'
    )
    const groupedDual = {
      models: {
        currentModelId: 'copilot/gemini-4-neon:low',
        availableModels: [
          { modelId: 'copilot/gemini-4-neon:low', name: 'Gemini 4 Neon · Copilot (Low)' }
        ]
      },
      configOptions: groupedConfig
    }
    expect(backend.movedAfterResume?.(aliasCursor, groupedDual)).toBe(false)
    expect(backend.offeredResumeModel?.(aliasCursor, groupedDual)).toBe('copilot/gemini-4-neon:low')
  })
})
