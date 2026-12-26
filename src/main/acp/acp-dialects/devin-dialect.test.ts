import { describe, expect, it } from 'vitest'
import { DEVIN_LAUNCH_SPEC } from '../../devin/devin-acp-launch-spec'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { applyAcpSessionOption } from '../options/acp-session-option-write'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import { AcpStructuredChildren } from '../session/children/acp-structured-child-lifecycle'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'
import {
  DEVIN_ACP_DIALECT,
  devinListedModelSelection,
  resolveDevinUnlistedChatModel
} from './devin-dialect'

// Captured from Devin CLI 3000.14.30821's ask_user_question (one single- and one multi-select).
const askUserQuestion = {
  mode: 'form',
  sessionId: 'snowy-plain',
  requestedSchema: {
    type: 'object',
    properties: {
      q0: {
        type: 'string',
        title: 'Color',
        description: 'Which color?',
        oneOf: [
          { const: 'Red', title: 'Red' },
          { const: 'Blue', title: 'Blue' }
        ]
      },
      q1: {
        type: 'array',
        title: 'Fruits',
        description: 'Which fruits?',
        minItems: 1,
        items: {
          anyOf: [
            { const: 'Apple', title: 'Apple' },
            { const: 'Pear', title: 'Pear' }
          ]
        }
      }
    },
    required: ['q0', 'q1']
  },
  message: 'Which color?',
  _meta: { 'cognition.ai/allowOther': true, 'cognition.ai/toolCallId': 'call_ab6414fd766dac48' }
}

describe('Devin ask_user_question', () => {
  it('refuses forms that are not ask_user_question, such as /cloud-setup secrets', () => {
    const { _meta, ...unmarkedForm } = askUserQuestion
    const { 'cognition.ai/allowOther': _allowOther, ...noOtherMeta } = _meta
    const noOtherForm = { ...askUserQuestion, _meta: noOtherMeta }
    const cloudSetupForm = {
      ...askUserQuestion,
      _meta: { ..._meta, 'cognition.ai/cloudSetupSecretValues': {} }
    }
    for (const form of [unmarkedForm, noOtherForm, cloudSetupForm]) {
      expect(() => DEVIN_ACP_DIALECT.request?.('elicitation/create', form)).toThrow(
        expect.objectContaining({ code: -32602 })
      )
    }
  })
})

describe('Devin CLI-to-ACP model and effort mapping', () => {
  const LISTED_MODELS = [
    'swe-2-1-medium',
    'claude-opus-5-5-medium',
    'kimi-k3-1-pro-max',
    'kimi-k2-6',
    'fusion-claude-opus-5-5-medium-sidekick-swe-2-medium',
    'fusion-claude-opus-5-5-medium-sidekick-swe-2-high'
  ]

  it('splits unlisted CLI variants and family slugs into listed ACP models without guessing ambiguous bases', () => {
    expect(resolveDevinUnlistedChatModel('swe-2-1-high', LISTED_MODELS)).toEqual({
      model: 'swe-2-1-medium',
      effort: 'high',
      fastMode: 'false',
      thinking: 'false'
    })
    expect(resolveDevinUnlistedChatModel('swe-2.1', LISTED_MODELS)).toEqual({
      model: 'swe-2-1-medium',
      fastMode: 'false',
      thinking: 'false'
    })
    expect(resolveDevinUnlistedChatModel('swe-2.1-xhigh', LISTED_MODELS)).toEqual({
      model: 'swe-2-1-medium',
      effort: 'xhigh',
      fastMode: 'false',
      thinking: 'false'
    })
    expect(resolveDevinUnlistedChatModel('kimi-k3-1-pro-low', LISTED_MODELS)).toEqual({
      model: 'kimi-k3-1-pro-max',
      effort: 'low',
      fastMode: 'false',
      thinking: 'false'
    })
    expect(resolveDevinUnlistedChatModel('kimi-k2.6', LISTED_MODELS)).toEqual({
      model: 'kimi-k2-6',
      fastMode: 'false',
      thinking: 'false'
    })

    // Already-listed models, speed/priority/context variants, non-thinking suffixes, and fusion sidekicks stay untouched.
    expect(resolveDevinUnlistedChatModel('swe-2-1-medium', LISTED_MODELS)).toBeNull()
    expect(resolveDevinUnlistedChatModel('kimi-k2-6', LISTED_MODELS)).toBeNull()
    expect(resolveDevinUnlistedChatModel('kimi-k2-6-high', LISTED_MODELS)).toBeNull()
    expect(resolveDevinUnlistedChatModel('swe-2-1-high-lightning', LISTED_MODELS)).toBeNull()
    expect(resolveDevinUnlistedChatModel('gpt-6-2-astra-high-priority', LISTED_MODELS)).toBeNull()
    expect(resolveDevinUnlistedChatModel('glm-5-2-max-1m', LISTED_MODELS)).toBeNull()
    expect(
      resolveDevinUnlistedChatModel('fusion-claude-opus-5-5-medium-sidekick-swe-2-low', [
        'fusion-claude-opus-5-5-medium-sidekick-swe-2-medium'
      ])
    ).toBeNull()

    const listedRows = LISTED_MODELS.map((id) => ({ id, label: id, isDefault: false, efforts: [] }))
    expect(devinListedModelSelection({ model: 'swe-2-1-high' }, listedRows)).toEqual({
      model: 'swe-2-1-medium',
      effort: 'high'
    })
    expect(
      devinListedModelSelection({ model: 'swe-2-1-high', effort: 'xhigh' }, listedRows)
    ).toEqual({
      model: 'swe-2-1-medium',
      effort: 'xhigh'
    })
    expect(devinListedModelSelection({ model: 'swe-2.1' }, listedRows)).toEqual({
      model: 'swe-2-1-medium'
    })
    expect(devinListedModelSelection({ model: 'swe-2-1-high', effort: '' }, listedRows)).toEqual({
      model: 'swe-2-1-medium',
      effort: 'high'
    })
    expect(devinListedModelSelection({ model: 'swe-2-1-medium' }, listedRows)).toBeNull()
  })

  const makeConfig = (model: string, effort: string): SessionConfigOption[] => {
    const modelOption: SessionConfigOption = {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: model,
      options: LISTED_MODELS.map((value) => ({ value, name: value }))
    }
    if (model === 'kimi-k2-6') {
      return [modelOption]
    }
    return [
      modelOption,
      {
        id: 'thought_level',
        name: 'Thought level',
        category: 'thought_level',
        type: 'select',
        currentValue: effort,
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'XHigh' },
          { value: 'max', name: 'Max' }
        ]
      }
    ]
  }

  const bindRetireSession = (session: AcpStructuredSession) => {
    const children = new AcpStructuredChildren(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connectionLost reads only spec and stopGraceMs from deps.
      { spec: DEVIN_LAUNCH_SPEC, stopGraceMs: 10 } as unknown as ConstructorParameters<
        typeof AcpStructuredChildren
      >[0]
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connectionLost reads the session identity and journal fields.
    const child = session as unknown as AcpStructuredChild
    children.sessions.set(session.sessionId, child)
    const retired: Error[] = []
    return {
      retired,
      retire: (error: Error) => {
        retired.push(error)
        children.connectionLost(child, error)
      }
    }
  }

  it('rewrites CLI variant ids before ACP set_config_option so Devin never receives -32602', async () => {
    let serverModel = 'claude-opus-5-5-medium'
    let serverEffort = 'medium'
    const writes: [string, string][] = []
    const options = new AcpStructuredOptions(DEVIN_ACP_DIALECT)
    options.adoptSession({ configOptions: makeConfig(serverModel, serverEffort) }, 'new')
    const connection = {
      setConfigOption: async (configId: string, value: string) => {
        if (configId === 'model' && !LISTED_MODELS.includes(value)) {
          throw new Error(`Invalid params: Invalid value '${value}' for config option 'model'`)
        }
        writes.push([configId, value])
        if (configId === 'model') {
          serverModel = value
          serverEffort = 'medium'
        } else if (configId === 'thought_level') {
          serverEffort = value
        }
        return { configOptions: makeConfig(serverModel, serverEffort) }
      },
      setModel: async () => ({})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option write/apply reads only spec, options, and connection.
    const session = {
      spec: DEVIN_LAUNCH_SPEC,
      options,
      connection
    } as unknown as AcpStructuredSession
    const setOption = (key: string, value: string) =>
      applyAcpSessionOption(session, { key, value }, { agent: 'devin', timeoutMs: 5_000 })

    // Passing CLI variant swe-2-1-high maps to listed swe-2-1-medium + thought_level=high.
    await expect(
      applyAcpMessageOptions(session, { model: 'swe-2-1-high' }, setOption, () => true)
    ).resolves.toBe(true)
    expect(writes).toEqual([
      ['model', 'swe-2-1-medium'],
      ['thought_level', 'high']
    ])

    // Explicit --effort overrides the suffix encoded in the CLI variant id.
    writes.length = 0
    await expect(
      applyAcpMessageOptions(
        session,
        { model: 'swe-2-1-high', effort: 'xhigh' },
        setOption,
        () => true
      )
    ).resolves.toBe(true)
    expect(writes).toEqual([['thought_level', 'xhigh']])

    writes.length = 0
    await expect(
      applyAcpMessageOptions(session, { model: 'swe-2-1-minimal' }, setOption, () => true)
    ).rejects.toThrow(/has no minimal reasoning effort/)
    expect(writes).toEqual([])

    serverModel = 'claude-opus-5-5-medium'
    serverEffort = 'high'
    options.adoptSession({ configOptions: makeConfig(serverModel, serverEffort) }, 'loaded')
    writes.length = 0
    await expect(
      applyAcpMessageOptions(session, { model: 'swe-2-1-minimal' }, setOption, () => true)
    ).rejects.toThrow(/has no minimal reasoning effort/)
    expect(serverModel).toBe('claude-opus-5-5-medium')
    expect(serverEffort).toBe('high')
    expect(options.currentModel()).toBe('claude-opus-5-5-medium')
    expect(writes).toEqual([
      ['model', 'swe-2-1-medium'],
      ['model', 'claude-opus-5-5-medium'],
      ['thought_level', 'high']
    ])
  })

  it('retires the session when restoring the previous model fails after a refused effort', async () => {
    let serverModel = 'claude-opus-5-5-medium'
    let serverEffort = 'high'
    let switched = false
    const options = new AcpStructuredOptions(DEVIN_ACP_DIALECT)
    options.adoptSession({ configOptions: makeConfig(serverModel, serverEffort) }, 'loaded')
    const connection = {
      setConfigOption: async (configId: string, value: string) => {
        if (configId === 'model' && switched) {
          throw new Error('agent did not answer')
        }
        if (configId === 'model') {
          switched = true
          serverModel = value
          serverEffort = 'medium'
        } else if (configId === 'thought_level') {
          serverEffort = value
        }
        return { configOptions: makeConfig(serverModel, serverEffort) }
      },
      setModel: async () => ({})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option write/apply reads only spec, options, and connection; connectionLost reads the session identity.
    const session = {
      sessionId: 'chat-1',
      acquisitionGeneration: 'generation-1',
      spec: DEVIN_LAUNCH_SPEC,
      options,
      connection,
      journalClosed: null,
      lane: null,
      turns: null
    } as unknown as AcpStructuredSession
    const { retired, retire } = bindRetireSession(session)
    const setOption = (key: string, value: string) =>
      applyAcpSessionOption(session, { key, value }, { agent: 'devin', timeoutMs: 5_000 })

    await expect(
      applyAcpMessageOptions(
        session,
        { model: 'swe-2-1-minimal' },
        setOption,
        () => true,
        undefined,
        undefined,
        undefined,
        retire
      )
    ).rejects.toThrow(
      /has no minimal reasoning effort, and restoring the previous model failed \(agent did not answer\)\. The session has closed\. Reopen the chat and try again/
    )
    expect(retired.map((error) => error.message)).toEqual(['agent did not answer'])
    expect(session.journalClosed).toBe('agent did not answer')
    expect(serverModel).toBe('swe-2-1-medium')
  })

  it('retires the session when restoring the previous effort fails after a refused effort', async () => {
    let serverModel = 'claude-opus-5-5-medium'
    let serverEffort = 'high'
    const options = new AcpStructuredOptions(DEVIN_ACP_DIALECT)
    options.adoptSession({ configOptions: makeConfig(serverModel, serverEffort) }, 'loaded')
    const connection = {
      setConfigOption: async (configId: string, value: string) => {
        if (configId === 'thought_level' && value === 'high') {
          throw new Error('agent did not answer')
        }
        if (configId === 'model') {
          serverModel = value
          serverEffort = 'medium'
        } else if (configId === 'thought_level') {
          serverEffort = value
        }
        return { configOptions: makeConfig(serverModel, serverEffort) }
      },
      setModel: async () => ({})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option write/apply reads only spec, options, and connection; connectionLost reads the session identity.
    const session = {
      sessionId: 'chat-1',
      acquisitionGeneration: 'generation-1',
      spec: DEVIN_LAUNCH_SPEC,
      options,
      connection,
      journalClosed: null,
      lane: null,
      turns: null
    } as unknown as AcpStructuredSession
    const { retired, retire } = bindRetireSession(session)
    const setOption = (key: string, value: string) =>
      applyAcpSessionOption(session, { key, value }, { agent: 'devin', timeoutMs: 5_000 })

    await expect(
      applyAcpMessageOptions(
        session,
        { model: 'swe-2-1-minimal' },
        setOption,
        () => true,
        undefined,
        undefined,
        undefined,
        retire
      )
    ).rejects.toThrow(
      /has no minimal reasoning effort, and restoring the previous effort failed \(agent did not answer\)\. The session has closed\. Reopen the chat and try again/
    )
    expect(retired.map((error) => error.message)).toEqual(['agent did not answer'])
    expect(session.journalClosed).toBe('agent did not answer')
    expect(options.currentModel()).toBe('claude-opus-5-5-medium')
  })

  it('leaves the session open when an ordinary native option write times out', async () => {
    const options = new AcpStructuredOptions(DEVIN_ACP_DIALECT)
    options.adoptSession({ configOptions: makeConfig('claude-opus-5-5-medium', 'high') }, 'loaded')
    const connection = {
      setConfigOption: async () => {
        throw new Error('devin did not answer an option write within 5000ms')
      },
      setModel: async () => ({})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option write/apply reads only spec, options, and connection; connectionLost reads the session identity.
    const session = {
      sessionId: 'chat-1',
      acquisitionGeneration: 'generation-1',
      spec: DEVIN_LAUNCH_SPEC,
      options,
      connection,
      journalClosed: null,
      lane: null,
      turns: null
    } as unknown as AcpStructuredSession
    const { retired, retire } = bindRetireSession(session)
    const setOption = (key: string, value: string) =>
      applyAcpSessionOption(session, { key, value }, { agent: 'devin', timeoutMs: 5_000 })

    await expect(
      applyAcpMessageOptions(
        session,
        { model: 'swe-2-1-high' },
        setOption,
        () => true,
        undefined,
        undefined,
        undefined,
        retire
      )
    ).rejects.toThrow(/did not answer an option write within 5000ms/)
    expect(retired).toEqual([])
    expect(session.journalClosed).toBeNull()
  })
})
