import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { ANTIGRAVITY_LOST_MODELS_MESSAGE } from '../acp-dialects/antigravity-executor-error'
import { initializeAcpStructuredSession } from '../session/start/acp-structured-handshake'
import { AcpStructuredOptions } from './acp-structured-options'

describe('Antigravity backend-changed model restoration', () => {
  const apiKeyCatalog = () => ({
    models: {
      currentModelId: 'gemini-3.1-pro-high',
      availableModels: [
        { modelId: 'gemini-3.1-pro-low', name: 'Gemini 3.1 Pro (Low)' },
        { modelId: 'gemini-3.1-pro-high', name: 'Gemini 3.1 Pro (High)' },
        { modelId: 'gemini-3-flash-low', name: 'Gemini 3 Flash (Low)' },
        { modelId: 'gemini-3-flash-high', name: 'Gemini 3 Flash (High)' }
      ]
    },
    configOptions: [
      {
        id: 'model',
        category: 'model',
        name: 'Model',
        type: 'select' as const,
        currentValue: 'gemini-3.1-pro',
        options: [
          { value: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
          { value: 'gemini-3-flash', name: 'Gemini 3 Flash' }
        ]
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        name: 'Thought Level',
        type: 'select' as const,
        currentValue: 'high',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' }
        ]
      }
    ]
  })

  async function runSignInReplacement(input: {
    cursor?: string
    intendedOptions?: { model?: string; effort?: string }
    emptyCatalog?: boolean
    response?:
      | ReturnType<typeof apiKeyCatalog>
      | { configOptions: ReturnType<typeof apiKeyCatalog>['configOptions'] }
      | Record<string, never>
    onConfigWrite?: (
      configId: string,
      value: string,
      current: ReturnType<typeof apiKeyCatalog>['configOptions']
    ) => ReturnType<typeof apiKeyCatalog>['configOptions']
  }) {
    const writes: [string, string][] = []
    let currentConfig = apiKeyCatalog().configOptions
    const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
    const connection = {
      exited: false,
      closed: false,
      stderrTail: () => '',
      initialize: async () => ({
        protocolVersion: 1,
        authMethods: [{ id: 'gemini-api-key', name: 'Gemini API key' }],
        agentCapabilities: { sessionCapabilities: { resume: {} } }
      }),
      start: async (
        _params: unknown,
        onAccepted?: (accepted: {
          kind: 'new'
          sessionId: string
          response:
            | ReturnType<typeof apiKeyCatalog>
            | { configOptions: ReturnType<typeof apiKeyCatalog>['configOptions'] }
            | Record<string, never>
        }) => void
      ) => {
        const response = input.response ?? (input.emptyCatalog ? {} : apiKeyCatalog())
        currentConfig = 'configOptions' in response ? response.configOptions : []
        const accepted = { kind: 'new' as const, sessionId: 'replacement-session', response }
        onAccepted?.(accepted)
        return accepted
      },
      setConfigOption: async (configId: string, value: string) => {
        writes.push([configId, value])
        currentConfig = input.onConfigWrite
          ? input.onConfigWrite(configId, value, currentConfig)
          : currentConfig.map((opt) =>
              opt.id === configId ? { ...opt, currentValue: value } : opt
            )
        return { configOptions: currentConfig }
      },
      setModel: async () => ({})
    }
    const lane = {
      dispose: () => {},
      apply: () => {},
      translator: {
        providerSessionId: 'replacement-session',
        finishLoad: () => {},
        contextModels: () => []
      }
    }
    const opened = await initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only handshake-read members are exercised.
      {
        acquire: { identity: { sessionId: 'chat-sign-in' }, fence: 2, permissionMode: 'own' },
        signal: new AbortController().signal,
        deps: { now: () => 42 },
        generation: 'gen-2',
        launch: {
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          cwd: '/tmp',
          env: {},
          antigravityChatAuth: { method: 'gemini-api-key' as const },
          ...(input.intendedOptions ? { intendedOptions: input.intendedOptions } : {}),
          resume: {
            sessionId: 'prior-session',
            key: 'prior-key',
            cursor: input.cursor,
            mayBeUnsaved: async () => false,
            lossKeys: []
          }
        },
        connection,
        options,
        prompts: { withdrawAll: () => {}, withdrawPrompt: () => {} },
        child: {
          sessionId: 'chat-sign-in',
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
    return { opened, writes }
  }

  it('restores the last-used model on an unpinned chat after backend-changed instead of taking the default', async () => {
    const { opened, writes } = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-3-flash-low","mcp":[]}'
    })
    expect(writes).toEqual([
      ['model', 'gemini-3-flash'],
      ['thought_level', 'low']
    ])
    expect(opened.reportedOptions).toMatchObject({ model: 'gemini-3-flash', effort: 'low' })
    expect(opened.link?.handle.resumeCursor).toBe(
      '{"v":1,"auth":"gemini-api-key","model":"gemini-3-flash-low","mcp":[]}'
    )
  })

  it('keeps a pinned model that the new sign-in offers', async () => {
    const { opened, writes } = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high","mcp":[]}',
      intendedOptions: { model: 'gemini-3-flash', effort: 'high' }
    })
    expect(writes).toEqual([['model', 'gemini-3-flash']])
    expect(opened.reportedOptions).toMatchObject({ model: 'gemini-3-flash', effort: 'high' })
    expect(opened.link?.handle.resumeCursor).toBe(
      '{"v":1,"auth":"gemini-api-key","model":"gemini-3-flash-high","mcp":[]}'
    )
  })

  it('resumes a saved model with no level at the level its cursor ran', async () => {
    const { opened, writes } = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-3-flash-low","mcp":[]}',
      intendedOptions: { model: 'gemini-3-flash' }
    })
    expect(writes).toEqual([
      ['model', 'gemini-3-flash'],
      ['thought_level', 'low']
    ])
    expect(opened.reportedOptions).toMatchObject({ model: 'gemini-3-flash', effort: 'low' })
  })

  it('resumes a model saved since the cursor ran at the level that switch carries', async () => {
    const { opened, writes } = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-3.1-pro-low","mcp":[]}',
      intendedOptions: { model: 'gemini-3-flash' }
    })
    expect(writes).toEqual([
      ['model', 'gemini-3-flash'],
      ['thought_level', 'low']
    ])
    expect(opened.reportedOptions).toMatchObject({ model: 'gemini-3-flash', effort: 'low' })
  })

  it('fails start with modelUnavailable before returning a link when the intended model is not offered', async () => {
    const unpinnedFailure = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high","mcp":[]}'
    }).catch((error: unknown) => error)
    expect(unpinnedFailure).toBeInstanceOf(AgentSessionStartFailure)
    if (!(unpinnedFailure instanceof AgentSessionStartFailure)) {
      throw new Error('expected AgentSessionStartFailure')
    }
    expect(unpinnedFailure.retry).toBe('never')
    expect(unpinnedFailure.fact).toEqual({
      kind: 'modelUnavailable',
      detail: { text: 'gemini-4-neon-high', audience: 'log' },
      modelConfirmedGone: true
    })

    const pinnedFailure = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-3-flash-low","mcp":[]}',
      intendedOptions: { model: 'gemini-4-neon', effort: 'high' }
    }).catch((error: unknown) => error)
    expect(pinnedFailure).toBeInstanceOf(AgentSessionStartFailure)
    if (!(pinnedFailure instanceof AgentSessionStartFailure)) {
      throw new Error('expected AgentSessionStartFailure')
    }
    expect(pinnedFailure.fact).toEqual({
      kind: 'modelUnavailable',
      detail: { text: 'gemini-4-neon', audience: 'log' },
      modelConfirmedGone: true
    })
  })

  it('accepts an old resume cursor without a model field on an unpinned chat', async () => {
    const { opened, writes } = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login"}'
    })
    expect(writes).toEqual([])
    expect(opened.reportedOptions).toMatchObject({ model: 'gemini-3.1-pro', effort: 'high' })
  })

  it('fails closed with startFailed when the new session reports an empty model listing', async () => {
    const pinnedFailure = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high","mcp":[]}',
      intendedOptions: { model: 'gemini-4-neon', effort: 'high' },
      emptyCatalog: true
    }).catch((error: unknown) => error)
    expect(pinnedFailure).toBeInstanceOf(AgentSessionStartFailure)
    if (!(pinnedFailure instanceof AgentSessionStartFailure)) {
      throw new Error('expected AgentSessionStartFailure')
    }
    expect(pinnedFailure.retry).toBe('never')
    expect(pinnedFailure.fact).toEqual({
      kind: 'startFailed',
      detail: { text: ANTIGRAVITY_LOST_MODELS_MESSAGE, audience: 'person' }
    })

    const unpinnedFailure = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-3-flash-low","mcp":[]}',
      emptyCatalog: true
    }).catch((error: unknown) => error)
    expect(unpinnedFailure).toBeInstanceOf(AgentSessionStartFailure)
    if (!(unpinnedFailure instanceof AgentSessionStartFailure)) {
      throw new Error('expected AgentSessionStartFailure')
    }
    expect(unpinnedFailure.retry).toBe('never')
    expect(unpinnedFailure.fact).toEqual({
      kind: 'startFailed',
      detail: { text: ANTIGRAVITY_LOST_MODELS_MESSAGE, audience: 'person' }
    })
  })

  it('lets an explicit saved effort override a retired cursor level while still rejecting when no effort is saved', async () => {
    const colonResponse = {
      configOptions: [
        {
          id: 'model',
          category: 'model',
          name: 'Model',
          type: 'select' as const,
          currentValue: 'magpie/copilot/gemini-3.1-pro:high',
          options: [
            {
              value: 'magpie/copilot/gemini-3.1-pro:high',
              name: 'magpie/copilot/gemini-3.1-pro:high'
            },
            {
              value: 'magpie/copilot/gemini-4-neon:medium',
              name: 'magpie/copilot/gemini-4-neon:medium'
            },
            {
              value: 'magpie/copilot/gemini-4-neon:high',
              name: 'magpie/copilot/gemini-4-neon:high'
            }
          ]
        }
      ]
    }
    const retiredCursor =
      '{"v":1,"auth":"agy-login","model":"magpie/copilot/gemini-4-neon:low","mcp":[]}'

    const { opened, writes } = await runSignInReplacement({
      cursor: retiredCursor,
      intendedOptions: { effort: 'high' },
      response: colonResponse
    })
    expect(writes).toEqual([
      ['model', 'magpie/copilot/gemini-4-neon:medium'],
      ['model', 'magpie/copilot/gemini-4-neon:high']
    ])
    expect(opened.reportedOptions).toMatchObject({
      model: 'magpie/copilot/gemini-4-neon',
      effort: 'high'
    })
    expect(opened.link?.handle.resumeCursor).toBe(
      '{"v":1,"auth":"gemini-api-key","model":"magpie/copilot/gemini-4-neon:high","mcp":[]}'
    )

    const withoutEffort = await runSignInReplacement({
      cursor: retiredCursor,
      response: colonResponse
    }).catch((error: unknown) => error)
    expect(withoutEffort).toBeInstanceOf(AgentSessionStartFailure)
    if (!(withoutEffort instanceof AgentSessionStartFailure)) {
      throw new Error('expected AgentSessionStartFailure')
    }
    expect(withoutEffort.fact).toEqual({
      kind: 'modelUnavailable',
      detail: { text: 'magpie/copilot/gemini-4-neon:low', audience: 'log' },
      modelConfirmedGone: true
    })
  })

  it("lets the switched grouped selector's live level menu decide a pinned effort its variants lack", async () => {
    const catalog = apiKeyCatalog()
    const response = {
      models: {
        currentModelId: 'gemini-3.1-pro-high',
        availableModels: [
          ...catalog.models.availableModels,
          { modelId: 'copilot/gpt-sol:low', name: 'GPT Sol · Copilot (Low)' },
          { modelId: 'copilot/gpt-sol:high', name: 'GPT Sol · Copilot (High)' }
        ]
      },
      configOptions: catalog.configOptions.map((opt) =>
        opt.id === 'model'
          ? { ...opt, options: [...opt.options, { value: 'gpt-sol', name: 'GPT Sol · Copilot' }] }
          : opt
      )
    }
    const run = (liveLevels: string[]) =>
      runSignInReplacement({
        cursor: '{"v":1,"auth":"agy-login","model":"copilot/gpt-sol:max","mcp":[]}',
        intendedOptions: { model: 'gpt-sol', effort: 'max' },
        response,
        onConfigWrite: (configId, value, current) =>
          current.map((opt) =>
            opt.id === configId
              ? { ...opt, currentValue: value }
              : configId === 'model' && opt.id === 'thought_level'
                ? { ...opt, options: liveLevels.map((level) => ({ value: level, name: level })) }
                : opt
          )
      })
    const { opened, writes } = await run(['low', 'high', 'max'])
    expect(writes).toEqual([
      ['model', 'gpt-sol'],
      ['thought_level', 'max']
    ])
    expect(opened.reportedOptions).toMatchObject({ model: 'gpt-sol', effort: 'max' })

    const refused = await run(['low', 'high']).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(AgentSessionStartFailure)
  })

  it('fails with modelUnavailable when the effort write switches the session to a different model', async () => {
    const failure = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gemini-3-flash-low","mcp":[]}',
      onConfigWrite: (configId, value, current) =>
        configId === 'thought_level'
          ? current.map((opt) =>
              opt.id === 'model'
                ? { ...opt, currentValue: 'gemini-3.1-pro' }
                : opt.id === 'thought_level'
                  ? { ...opt, currentValue: value }
                  : opt
            )
          : current.map((opt) => (opt.id === configId ? { ...opt, currentValue: value } : opt))
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AgentSessionStartFailure)
    if (!(failure instanceof AgentSessionStartFailure)) {
      throw new Error('expected AgentSessionStartFailure')
    }
    expect(failure.retry).toBe('never')
    expect(failure.fact).toEqual({
      kind: 'modelUnavailable',
      detail: { text: 'Gemini 3 Flash (low)', audience: 'log' }
    })
  })

  it('restores a bare gateway family or concrete variant through its unique grouped selector on replacement', async () => {
    const groupedResponse = (splitFamily = false) => ({
      models: {
        currentModelId: 'gw/other-model',
        availableModels: [
          { modelId: 'gw/other-model', name: 'Other Model' },
          { modelId: 'gw/model-x:medium', name: 'Model X (Medium)' },
          { modelId: 'gw/model-x:high', name: 'Model X (High)' },
          ...(splitFamily ? [{ modelId: 'gw/model-x:max', name: 'Model X Max (Max)' }] : [])
        ]
      },
      configOptions: [
        {
          id: 'model',
          category: 'model',
          name: 'Model',
          type: 'select' as const,
          currentValue: 'gw/other-model',
          options: [
            { value: 'gw/other-model', name: 'Other Model' },
            { value: 'model-x-slug', name: 'Model X' },
            ...(splitFamily ? [{ value: 'model-x-max', name: 'Model X Max' }] : [])
          ]
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          name: 'Thought Level',
          type: 'select' as const,
          currentValue: 'high',
          options: [
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' }
          ]
        }
      ]
    })

    const barePinned = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gw/model-x","mcp":[]}',
      intendedOptions: { model: 'gw/model-x' },
      response: groupedResponse()
    })
    expect(barePinned.writes).toEqual([['model', 'model-x-slug']])
    expect(barePinned.opened.reportedOptions).toMatchObject({
      model: 'model-x-slug',
      effort: 'high'
    })
    expect(barePinned.opened.link?.handle.resumeCursor).toBe(
      '{"v":1,"auth":"gemini-api-key","model":"gw/model-x:high","mcp":[]}'
    )

    const bareWithEffort = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gw/model-x","mcp":[]}',
      intendedOptions: { model: 'gw/model-x', effort: 'medium' },
      response: groupedResponse()
    })
    expect(bareWithEffort.writes).toEqual([
      ['model', 'model-x-slug'],
      ['thought_level', 'medium']
    ])
    expect(bareWithEffort.opened.link?.handle.resumeCursor).toBe(
      '{"v":1,"auth":"gemini-api-key","model":"gw/model-x:medium","mcp":[]}'
    )

    const bareKeepingLastEffort = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gw/model-x:medium","mcp":[]}',
      intendedOptions: { model: 'gw/model-x' },
      response: groupedResponse()
    })
    expect(bareKeepingLastEffort.writes).toEqual([
      ['model', 'model-x-slug'],
      ['thought_level', 'medium']
    ])
    expect(bareKeepingLastEffort.opened.link?.handle.resumeCursor).toBe(
      '{"v":1,"auth":"gemini-api-key","model":"gw/model-x:medium","mcp":[]}'
    )

    const concreteUnpinned = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gw/model-x:medium","mcp":[]}',
      response: groupedResponse()
    })
    expect(concreteUnpinned.writes).toEqual([
      ['model', 'model-x-slug'],
      ['thought_level', 'medium']
    ])
    expect(concreteUnpinned.opened.link?.handle.resumeCursor).toBe(
      '{"v":1,"auth":"gemini-api-key","model":"gw/model-x:medium","mcp":[]}'
    )

    const splitFailure = await runSignInReplacement({
      cursor: '{"v":1,"auth":"agy-login","model":"gw/model-x","mcp":[]}',
      intendedOptions: { model: 'gw/model-x' },
      response: groupedResponse(true)
    }).catch((error: unknown) => error)
    expect(splitFailure).toBeInstanceOf(AgentSessionStartFailure)
    if (!(splitFailure instanceof AgentSessionStartFailure)) {
      throw new Error('expected AgentSessionStartFailure')
    }
    expect(splitFailure.fact).toEqual({
      kind: 'modelUnavailable',
      detail: { text: 'gw/model-x', audience: 'log' },
      modelConfirmedGone: true
    })
  })
})
