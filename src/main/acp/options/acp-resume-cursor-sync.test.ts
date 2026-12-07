import { describe, expect, it } from 'vitest'
import { appendAgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { AcpStructuredOptions } from './acp-structured-options'
import { applyAcpSessionOption, writeAcpSessionOption } from './acp-session-option-write'
import {
  bindAcpResumeCursor,
  buildAcpHandshakeLink,
  completeAcpHandshakeLink,
  syncAcpResumeCursor
} from './acp-resume-cursor-sync'
import { initializeAcpStructuredSession } from '../session/start/acp-structured-handshake'
import { AcpStructuredChildren } from '../session/children/acp-structured-child-lifecycle'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

it.each([
  ['the saved variant is active', 'copilot/gemini-4-neon:low', 'low', 'low', 'unchanged'],
  ['a reattached agent kept the saved variant', 'copilot/gemini-4-neon:low', 'low', 'low', 'kept'],
  [
    'a reattached agent reports a later variant',
    'copilot/gemini-4-neon:low',
    'low',
    'high',
    'later'
  ],
  ['a flat variant has no effort select', 'copilot/gemini-4-neon:low', 'low', 'low', 'flat'],
  ['a different variant is active', 'copilot/gemini-4-neon:high', 'high', 'high', 'restored'],
  ['the reported effort disagrees', 'copilot/gemini-4-neon:low', 'high', 'high', 'rejected'],
  ['the effort changes during setup', 'copilot/gemini-4-neon:low', 'low', 'high', 'rejected'],
  ['the write drops the model select', 'copilot/gemini-4-neon:low', 'low', 'high', 'model-missing'],
  ['the alias names the wrong family', 'copilot/gemini-4-neon:low', 'low', 'low', 'wrong-alias'],
  [
    'the initial concrete ID conflicts with effort',
    'copilot/gemini-4-neon:low',
    'high',
    'low',
    'initial-conflict'
  ],
  [
    'the concrete write reply conflicts with effort',
    'copilot/gemini-4-neon:low',
    'low',
    'high',
    'write-conflict'
  ],
  [
    'the grouped write reply omits effort',
    'copilot/gemini-4-neon:high',
    'high',
    'high',
    'effort-missing'
  ],
  [
    'the startup active ID conflicts with the selector',
    'copilot/gemini-4-neon:high',
    'low',
    'low',
    'active-conflict'
  ]
])(
  'checks grouped Antigravity model proof when %s',
  async (_, active, initial, latest, outcome) => {
    const saved = 'copilot/gemini-4-neon:low'
    const high = 'copilot/gemini-4-neon:high'
    const grouped = 'gemini-4-neon-·-copilot'
    const cursor = '{"v":1,"auth":"agy-login","model":"copilot/gemini-4-neon:low","mcp":[]}'
    const availableModels = [
      { modelId: saved, name: 'Gemini 4 Neon · Copilot (Low)' },
      { modelId: high, name: 'Gemini 4 Neon · Copilot (High)' }
    ]
    const configOptions = (effort: string, model = grouped) => [
      {
        id: 'model',
        category: 'model',
        name: 'Model',
        type: 'select' as const,
        currentValue: model,
        options: [
          { value: grouped, name: 'Gemini 4 Neon · Copilot' },
          { value: 'gemini-4-carbon-·-copilot', name: 'Gemini 4 Carbon · Copilot' }
        ]
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        name: 'Thought Level',
        type: 'select' as const,
        currentValue: effort,
        options: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' }
        ]
      }
    ]
    const selector =
      outcome === 'wrong-alias'
        ? 'gemini-4-carbon-·-copilot'
        : outcome === 'initial-conflict' || outcome === 'active-conflict'
          ? saved
          : grouped
    const response = {
      models: {
        currentModelId: active,
        availableModels
      },
      configOptions:
        outcome === 'flat'
          ? [
              {
                ...configOptions(initial, saved)[0]!,
                options: availableModels.map(({ modelId, name }) => ({ value: modelId, name }))
              }
            ]
          : configOptions(initial, selector)
    }
    const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    options.adoptSession(response)
    if (outcome !== 'flat') {
      options.adoptConfigOptions(configOptions(latest, outcome === 'later' ? high : selector))
    }
    const kept = outcome === 'kept' || outcome === 'later'
    const connection: Parameters<typeof completeAcpHandshakeLink>[0]['connection'] = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This handshake step only checks whether a kept connection exists.
      kept: kept ? ({} as never) : null,
      setConfigOption: async (id, value) => {
        if (outcome === 'flat' && id === 'mode' && value === 'default') {
          return { configOptions: response.configOptions }
        }
        if (outcome === 'unchanged' || outcome === 'flat' || kept) {
          throw new Error('the running model should not be reset')
        }
        if (id !== 'model' || value !== saved) {
          throw new Error('unexpected model write')
        }
        if (outcome === 'restored') {
          return { configOptions: [{ ...configOptions('low')[0]!, currentValue: value }] }
        }
        switch (outcome) {
          case 'model-missing':
            return { configOptions: [] }
          case 'effort-missing':
            return { configOptions: [configOptions('low')[0]!] }
          case 'write-conflict':
            return { configOptions: configOptions('high', saved) }
          default:
            return {
              configOptions: configOptions('low', outcome === 'wrong-alias' ? selector : grouped)
            }
        }
      },
      setModel: async () => ({})
    }
    const opened = completeAcpHandshakeLink(
      {
        launch: {
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          command: 'agy',
          prefixArgs: [],
          args: ['acp'],
          cwd: '/tmp',
          env: {},
          envToDelete: [],
          fullAccess: false,
          resume: {
            sessionId: 'native-grouped',
            key: 'k',
            cursor,
            mayBeUnsaved: async () => false,
            lossKeys: []
          }
        },
        connection,
        options,
        acquire: { fence: 2 },
        deps: {},
        signal: new AbortController().signal
      },
      { kind: 'resume', sessionId: 'native-grouped', response },
      null
    )
    if (!kept && !['unchanged', 'restored', 'flat'].includes(outcome)) {
      await expect(opened).rejects.toThrow(`antigravity did not restore the saved model ${saved}`)
      return
    }
    await expect(opened).resolves.toMatchObject({
      link: { origin: 'resumed', handle: { nativeId: 'native-grouped' } },
      resumeCursor:
        outcome === 'later'
          ? '{"v":1,"auth":"agy-login","model":"copilot/gemini-4-neon:high","mcp":[]}'
          : cursor
    })
    expect(options.concreteModelId()).toBe(outcome === 'later' ? high : saved)
    if (outcome === 'flat') {
      await writeAcpSessionOption(
        connection,
        options,
        { method: 'config', configId: 'mode', value: 'default' },
        { agent: 'antigravity', timeoutMs: 5_000, key: 'permissionMode', value: 'ask' }
      )
      options.adoptConfigOptions(response.configOptions)
      expect(options.matchesNativeRestoredOption('model', saved)).toBe(true)
    }
    if (outcome === 'unchanged') {
      const session = { spec: ANTIGRAVITY_LAUNCH_SPEC, options }
      const apply = (model: string) =>
        applyAcpMessageOptions(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only spec and options are needed with the expected controls already applied.
          session as unknown as AcpStructuredSession,
          { model },
          async (key, value) => {
            throw new Error(`unexpected ${key} write to ${value}`)
          },
          () => true
        )
      await expect(apply(grouped)).resolves.toBe(true)
      await expect(apply(saved)).resolves.toBe(true)
      let persisted: string | undefined
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Cursor sync only reads the lane's provider session ID.
      const child = {
        ...session,
        connection,
        sessionId: 'chat-grouped',
        fence: 2,
        lane: { translator: { providerSessionId: 'native-grouped' } }
      } as unknown as Parameters<typeof bindAcpResumeCursor>[0] & { connection: typeof connection }
      bindAcpResumeCursor(
        child,
        {
          persistResumePoint: async ({ handle }) => void (persisted = handle.resumeCursor)
        },
        cursor
      )
      await applyAcpSessionOption(
        child,
        { key: 'model', value: grouped },
        { agent: 'antigravity', timeoutMs: 5_000 }
      )
      await child.resumeCursorWrite
      expect(persisted ?? child.resumeCursor).toBe(cursor)
      await expect(apply(saved)).resolves.toBe(true)
      options.adoptConfigOptions(configOptions('high'))
      expect(options.concreteModelId()).toBe(grouped)
      await expect(apply(saved)).rejects.toThrow('unexpected model write')
    }
  }
)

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
