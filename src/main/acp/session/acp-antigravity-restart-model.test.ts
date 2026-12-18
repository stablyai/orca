import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendFileSync, mkdirSync, utimesSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { ANTIGRAVITY_LOST_MODELS_MESSAGE } from '../acp-dialects/antigravity-executor-error'
import type { ModelInfo, SessionConfigOption } from '../generated/acp-protocol.generated'
import { FakeAcpChild, PID } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'
import { resolveAcpLaunchResume } from './start/acp-session-reopen-failure'

type StubOpenBehavior = {
  includeNeon?: boolean
  emptyCatalog?: boolean
  logFailure?: 'loadCodeAssist-eof' | 'permission-denied'
  failResume?: boolean
  poisonOnPrompt?: number
  mediaBudgetOnPrompt?: number
  initialModel?: { model: string; effort: string }
}

type PromptExecution = {
  openIndex: number
  sessionId: string
  model: string
  effort: string
  concreteModel: string
}

const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

const MODEL_EFFORTS: Record<string, readonly string[]> = {
  'gemini-3.1-pro': ['low', 'high'],
  'gemini-3-flash': ['low', 'high'],
  'gemini-4-neon': ['high']
}

const MODEL_LABELS: Record<string, string> = {
  'gemini-3.1-pro': 'Gemini 3.1 Pro',
  'gemini-3-flash': 'Gemini 3 Flash',
  'gemini-4-neon': 'Gemini 4 Neon'
}

function readStringParam(params: unknown, key: string): string | undefined {
  if (typeof params !== 'object' || params === null || !(key in params)) {
    return undefined
  }
  const value = Reflect.get(params, key)
  return typeof value === 'string' ? value : undefined
}

function buildCatalog(
  currentModel: string,
  currentEffort: string,
  includeNeon: boolean
): {
  models: { currentModelId: string; availableModels: ModelInfo[] }
  configOptions: SessionConfigOption[]
} {
  const families = includeNeon
    ? ['gemini-3.1-pro', 'gemini-3-flash', 'gemini-4-neon']
    : ['gemini-3.1-pro', 'gemini-3-flash']
  const availableModels: ModelInfo[] = families.flatMap((family) =>
    MODEL_EFFORTS[family]!.map((effort) => ({
      modelId: `${family}-${effort}`,
      name: `${MODEL_LABELS[family]} (${effort[0]!.toUpperCase()}${effort.slice(1)})`
    }))
  )
  const efforts = MODEL_EFFORTS[currentModel] ?? ['low', 'high']
  const configOptions: SessionConfigOption[] = [
    {
      id: 'mode',
      category: 'mode',
      name: 'Permission mode',
      type: 'select',
      currentValue: 'default',
      options: [{ value: 'default', name: 'Default' }]
    },
    {
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select',
      currentValue: currentModel,
      options: families.map((family) => ({ value: family, name: MODEL_LABELS[family]! }))
    },
    {
      id: 'thought_level',
      category: 'thought_level',
      name: 'Thought Level',
      type: 'select',
      currentValue: currentEffort,
      options: efforts.map((effort) => ({
        value: effort,
        name: `${effort[0]!.toUpperCase()}${effort.slice(1)}`
      }))
    }
  ]
  return {
    models: { currentModelId: `${currentModel}-${currentEffort}`, availableModels },
    configOptions
  }
}

async function createAntigravityRestartRig(input: {
  initialMcpNames?: string[]
  openBehavior: (openIndex: number) => StubOpenBehavior
}) {
  const spec = {
    ...ANTIGRAVITY_LAUNCH_SPEC,
    resumePreference: 'resume' as const,
    configuredModel: async () => undefined,
    prepareSessionStore: undefined
  }
  const antigravityChatAuth = { method: 'oauth-personal' as const }
  let orcaMcpServerNames = [...(input.initialMcpNames ?? [])]
  let clock = HOST_TEST_NOW
  let openCount = 0
  let sessionCounter = 0
  const savedSessionModels = new Map<string, { model: string; effort: string }>()
  const agents: AcpScriptedAgent[] = []
  const promptExecutions: PromptExecution[] = []
  let host: StructuredAgentSessionHost | undefined
  let rigRef: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined

  const resolveLaunch = async (params?: { identity?: { sessionId?: string } }) => {
    const sessionId = params?.identity?.sessionId ?? HOST_TEST_SESSION
    const record = rigRef?.store.getRecord(sessionId)
    const resume = record
      ? await resolveAcpLaunchResume({
          agent: 'antigravity',
          sessionId,
          dialect: spec.dialect,
          providerHandleChain: record.providerHandleChain,
          savedSession: {
            hasProviderTurn: async (sid, nativeId) =>
              rigRef!.journal(sid).reads.hasProviderTurn(nativeId),
            hasRecordedItem: async (sid, itemId) =>
              rigRef!.journal(sid).reads.hasRecordedItem(itemId)
          }
        })
      : null
    const tempHome = rigRef?.root ?? tmpdir()
    return {
      spec,
      sessionId,
      dataDirectory: tempHome,
      antigravityChatAuth,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tempHome,
      env: {
        HOME: tempHome,
        USERPROFILE: tempHome
      },
      envToDelete: [],
      fullAccess: false,
      orcaMcpServerNames: [...orcaMcpServerNames],
      ...(record?.options?.model || record?.options?.effort
        ? { intendedOptions: { model: record.options.model, effort: record.options.effort } }
        : {}),
      resume
    }
  }

  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch,
    readLaunch: (identity) => resolveLaunch({ identity }),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 1_000,
    now: () => ++clock,
    persistResumePoint: async ({ sessionId, fence, handle }) => {
      await rigRef?.store.updateRecord(sessionId, {
        kind: 'resume-point',
        args: { fence, handle, now: ++clock }
      })
    },
    connect: (connectInput, options) => {
      const openIndex = openCount++
      const behavior = input.openBehavior(openIndex)
      if (behavior.logFailure) {
        const logDir = join(rigRef?.root ?? tmpdir(), '.gemini', 'antigravity-cli', 'log')
        mkdirSync(logDir, { recursive: true })
        const logFile = join(logDir, `acp-server-20261218_000000-${PID}.log`)
        const cause =
          behavior.logFailure === 'loadCodeAssist-eof'
            ? 'Post "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF'
            : 'PERMISSION_DENIED (code 403)'
        appendFileSync(
          logFile,
          `I1218 02:04:31.000000       1 serve.go:30] Starting ACP server (pid 1)\nE1218 02:04:32.368304     205 errorreport.go:287] failed to resolve user tier from LoadCodeAssist: ${cause}\n`
        )
        utimesSync(logFile, new Date(2_000_000_000_000), new Date(2_000_000_000_000))
      }
      const includeNeon = behavior.includeNeon ?? false
      const live = {
        sessionId: '',
        model: behavior.initialModel?.model ?? 'gemini-3.1-pro',
        effort: behavior.initialModel?.effort ?? 'high'
      }
      const agent = new AcpScriptedAgent()
      agent.on('initialize', (req) =>
        agent.reply(req, {
          protocolVersion: 1,
          authMethods: [
            { id: 'oauth-personal', name: 'Google' },
            { id: 'gemini-api-key', name: 'Gemini API key' }
          ],
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      agent.on('authenticate', (req) => agent.reply(req, {}))
      agent.on('session/new', (req) => {
        sessionCounter += 1
        live.sessionId = `stub-session-${sessionCounter}`
        live.model = behavior.initialModel?.model ?? 'gemini-3.1-pro'
        live.effort = behavior.initialModel?.effort ?? 'high'
        savedSessionModels.set(live.sessionId, { model: live.model, effort: live.effort })
        if (behavior.emptyCatalog) {
          agent.reply(req, {
            sessionId: live.sessionId,
            configOptions: [
              {
                id: 'mode',
                category: 'mode',
                name: 'Permission mode',
                type: 'select',
                currentValue: 'default',
                options: [{ value: 'default', name: 'Default' }]
              }
            ]
          })
          return
        }
        agent.reply(req, {
          sessionId: live.sessionId,
          ...buildCatalog(live.model, live.effort, includeNeon)
        })
      })
      agent.on('session/resume', (req) => {
        if (behavior.failResume) {
          agent.fail(req, -32002, 'Resource not found')
          return
        }
        live.sessionId = readStringParam(req.params, 'sessionId') ?? 'resumed-session'
        const saved = savedSessionModels.get(live.sessionId)
        if (saved) {
          live.model = saved.model
          live.effort = saved.effort
        }
        agent.reply(req, buildCatalog(live.model, live.effort, includeNeon))
      })
      agent.on('session/set_config_option', (req) => {
        const configId = readStringParam(req.params, 'configId')
        const value = readStringParam(req.params, 'value')
        if (configId === 'model' && value) {
          const allowed = includeNeon
            ? ['gemini-3.1-pro', 'gemini-3-flash', 'gemini-4-neon']
            : ['gemini-3.1-pro', 'gemini-3-flash']
          if (!allowed.includes(value)) {
            agent.fail(req, -32602, 'Invalid params', { details: `Unknown model ID: ${value}` })
            return
          }
          live.model = value
          const efforts = MODEL_EFFORTS[live.model]!
          if (!efforts.includes(live.effort)) {
            live.effort = efforts[0]!
          }
        } else if (configId === 'thought_level' && value) {
          const efforts = MODEL_EFFORTS[live.model] ?? []
          if (!efforts.includes(value)) {
            agent.fail(req, -32602, 'Invalid params', { details: `Unknown effort: ${value}` })
            return
          }
          live.effort = value
        }
        if (live.sessionId) {
          savedSessionModels.set(live.sessionId, { model: live.model, effort: live.effort })
        }
        agent.reply(req, {
          configOptions: behavior.emptyCatalog
            ? [
                {
                  id: 'mode',
                  category: 'mode',
                  name: 'Permission mode',
                  type: 'select',
                  currentValue: 'default',
                  options: [{ value: 'default', name: 'Default' }]
                }
              ]
            : buildCatalog(live.model, live.effort, includeNeon).configOptions
        })
      })
      agent.on('session/set_model', (req) => {
        const modelId = readStringParam(req.params, 'modelId') ?? ''
        const dash = modelId.lastIndexOf('-')
        const family = dash > 0 ? modelId.slice(0, dash) : modelId
        const effort = dash > 0 ? modelId.slice(dash + 1) : live.effort
        const allowed = includeNeon
          ? ['gemini-3.1-pro', 'gemini-3-flash', 'gemini-4-neon']
          : ['gemini-3.1-pro', 'gemini-3-flash']
        if (!allowed.includes(family) || !(MODEL_EFFORTS[family] ?? []).includes(effort)) {
          agent.fail(req, -32602, 'Invalid params', { details: `Unknown model ID: ${modelId}` })
          return
        }
        live.model = family
        live.effort = effort
        if (live.sessionId) {
          savedSessionModels.set(live.sessionId, { model: live.model, effort: live.effort })
        }
        agent.reply(req, {})
      })
      let promptCount = 0
      agent.on('session/prompt', (req) => {
        promptCount += 1
        if (behavior.poisonOnPrompt === promptCount) {
          agent.fail(req, -32603, 'Internal error', {
            details: 'INVALID_ARGUMENT (code 400): Corrupted thought signature'
          })
          return
        }
        if (behavior.mediaBudgetOnPrompt === promptCount) {
          // agy 1.5.31's own reply and ending once the chat's media passes its request budget.
          agent.notify('session/update', {
            sessionId: live.sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: {
                type: 'text',
                text: '\n\u26a0 agent executor error: generating and executing: resolving message[13] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824\n'
              }
            }
          })
          agent.reply(req, { stopReason: 'end_turn' })
          return
        }
        promptExecutions.push({
          openIndex,
          sessionId: live.sessionId,
          model: live.model,
          effort: live.effort,
          concreteModel: `${live.model}-${live.effort}`
        })
        agent.reply(req, { stopReason: 'end_turn' })
      })
      agents.push(agent)
      return new FakeAcpChild(connectInput, options, agent)
    },
    onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })

  const registry = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'antigravity',
      agent: 'antigravity',
      providerHandle: undefined,
      accountHome: { variable: 'GEMINI_HOME', path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  rigRef = rig
  host = rig.host
  disposals.push(async () => {
    await rig.host.close(HOST_TEST_SESSION, 'evict').catch(() => undefined)
    await router.closeAll()
    await rig.dispose()
    agents.forEach((scripted) => scripted.close())
  })

  const sendAndComplete = async (
    text: string,
    carried?: { model?: string; effort?: string }
  ): Promise<string> => {
    const sent = rig.send(text, undefined, {
      ...(carried ? { carried } : {}),
      fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                kind: 'turn',
                userItemId: agentJournalSubmissionKey(sent.id),
                state: 'completed'
              })
            })
          ])
        }
      })
    })
    return sent.id
  }

  const sendExpectReturned = async (
    text: string,
    carried?: { model?: string; effort?: string }
  ) => {
    const sent = rig.send(text, undefined, {
      ...(carried ? { carried } : {}),
      fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await rig.drafts()).toContainEqual(expect.objectContaining({ state: 'returned' }))
    })
    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    if (!history.ok) {
      throw new Error('history refused')
    }
    return { id: sent.id, items: history.page.items, drafts: await rig.drafts() }
  }

  const headLink = () =>
    agentSessionProviderHandleChainHead(rig.store.getRecord(HOST_TEST_SESSION)!.providerHandleChain)

  return {
    rig,
    agents,
    promptExecutions,
    headLink,
    sendAndComplete,
    sendExpectReturned,
    setMcpNames: (next: string[]) => {
      orcaMcpServerNames = [...next]
    }
  }
}

describe('Antigravity keeps chat model across session restarts', () => {
  it('1a: keeps recorded model on an unpinned chat across mcp-servers-changed', async () => {
    const chat = await createAntigravityRestartRig({
      initialMcpNames: ['docs_11111111'],
      openBehavior: (openIndex) =>
        openIndex === 0
          ? { initialModel: { model: 'gemini-3-flash', effort: 'low' } }
          : { initialModel: { model: 'gemini-3.1-pro', effort: 'high' } }
    })

    await chat.sendAndComplete('Turn 1 unpinned')
    expect(chat.promptExecutions).toHaveLength(1)
    expect(chat.promptExecutions[0]!.concreteModel).toBe('gemini-3-flash-low')
    expect(JSON.parse(chat.headLink()?.handle.resumeCursor ?? '{}')).toMatchObject({
      model: 'gemini-3-flash-low'
    })

    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    chat.setMcpNames([])

    await chat.sendAndComplete('Turn 2 after MCP removal')
    expect(chat.promptExecutions).toHaveLength(2)
    expect(chat.promptExecutions[1]!.concreteModel).toBe('gemini-3-flash-low')
    expect(chat.headLink()?.replaces?.reason).toBe('mcp-servers-changed')
    expect(JSON.parse(chat.headLink()?.handle.resumeCursor ?? '{}')).toMatchObject({
      model: 'gemini-3-flash-low'
    })
  })

  it('1b: fails closed with modelUnavailable and keeps message as returned card when a pinned model is unlisted after mcp-servers-changed', async () => {
    const chat = await createAntigravityRestartRig({
      initialMcpNames: ['docs_11111111'],
      openBehavior: (openIndex) => ({ includeNeon: openIndex === 0 })
    })

    await chat.sendAndComplete('Turn 1 pinned neon', { model: 'gemini-4-neon', effort: 'high' })
    expect(chat.promptExecutions).toHaveLength(1)
    expect(chat.promptExecutions[0]!.concreteModel).toBe('gemini-4-neon-high')
    const turn1Head = chat.headLink()

    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    chat.setMcpNames([])

    const { items } = await chat.sendExpectReturned('Turn 2 after MCP removal', {
      model: 'gemini-4-neon',
      effort: 'high'
    })
    expect(chat.promptExecutions).toHaveLength(1)
    expect(chat.agents[1]!.frames.some(({ method }) => method === 'session/prompt')).toBe(false)
    expect(chat.headLink()?.handle.nativeId).toBe(turn1Head?.handle.nativeId)
    expect(items).toContainEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          kind: 'status',
          tone: 'error',
          text: expect.stringContaining("Antigravity couldn't use gemini-4-neon")
        })
      })
    )
  })

  it('1c: keeps a pinned listed model across mcp-servers-changed', async () => {
    const chat = await createAntigravityRestartRig({
      initialMcpNames: ['docs_11111111'],
      openBehavior: () => ({ initialModel: { model: 'gemini-3.1-pro', effort: 'high' } })
    })

    await chat.sendAndComplete('Turn 1 pinned flash', { model: 'gemini-3-flash', effort: 'low' })
    expect(chat.promptExecutions).toHaveLength(1)
    expect(chat.promptExecutions[0]!.concreteModel).toBe('gemini-3-flash-low')

    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    chat.setMcpNames([])

    await chat.sendAndComplete('Turn 2 after MCP removal', {
      model: 'gemini-3-flash',
      effort: 'low'
    })
    expect(chat.promptExecutions).toHaveLength(2)
    expect(chat.promptExecutions[1]!.concreteModel).toBe('gemini-3-flash-low')
    expect(chat.headLink()?.replaces?.reason).toBe('mcp-servers-changed')
  })

  it('honors a send model override when a saved pinned model is unlisted after mcp-servers-changed', async () => {
    const chat = await createAntigravityRestartRig({
      initialMcpNames: ['docs_11111111'],
      openBehavior: (openIndex) => ({ includeNeon: openIndex === 0 })
    })

    // Save Neon on the chat record (so launch.intendedOptions holds Neon), then run Turn 1.
    await chat.rig.store.replaceSessionOptions({
      sessionId: HOST_TEST_SESSION,
      fence: chat.rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
      options: { model: 'gemini-4-neon', effort: 'high' },
      now: HOST_TEST_NOW + 1
    })
    await chat.sendAndComplete('Turn 1 saved neon')
    expect(chat.promptExecutions).toHaveLength(1)
    expect(chat.promptExecutions[0]!.concreteModel).toBe('gemini-4-neon-high')

    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    chat.setMcpNames([])

    // Sending with an explicit listed override (Flash) must succeed instead of failing on saved Neon.
    await chat.sendAndComplete('Turn 2 explicit flash override', {
      model: 'gemini-3-flash',
      effort: 'low'
    })
    expect(chat.promptExecutions).toHaveLength(2)
    expect(chat.promptExecutions[1]!.concreteModel).toBe('gemini-3-flash-low')
    expect(chat.headLink()?.replaces?.reason).toBe('mcp-servers-changed')
    expect(JSON.parse(chat.headLink()?.handle.resumeCursor ?? '{}')).toMatchObject({
      model: 'gemini-3-flash-low'
    })
  })

  it('2: keeps recorded model on an unpinned chat across restore-failed-catch-up', async () => {
    const chat = await createAntigravityRestartRig({
      openBehavior: (openIndex) =>
        openIndex === 0
          ? { initialModel: { model: 'gemini-3-flash', effort: 'low' } }
          : { failResume: true, initialModel: { model: 'gemini-3.1-pro', effort: 'high' } }
    })

    await chat.sendAndComplete('Turn 1 unpinned')
    expect(chat.promptExecutions).toHaveLength(1)
    expect(chat.promptExecutions[0]!.concreteModel).toBe('gemini-3-flash-low')

    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')

    await chat.sendAndComplete('Turn 2 after resume failure')
    expect(chat.promptExecutions).toHaveLength(2)
    expect(chat.promptExecutions[1]!.concreteModel).toBe('gemini-3-flash-low')
    expect(chat.headLink()?.replaces?.reason).toBe('restore-failed-catch-up')
    expect(JSON.parse(chat.headLink()?.handle.resumeCursor ?? '{}')).toMatchObject({
      model: 'gemini-3-flash-low'
    })
  })

  it('keeps recorded model on an unpinned chat across unsaved supersedesKey takeover', async () => {
    const chat = await createAntigravityRestartRig({
      openBehavior: (openIndex) =>
        openIndex === 0
          ? { initialModel: { model: 'gemini-3-flash', effort: 'low' } }
          : { failResume: true, initialModel: { model: 'gemini-3.1-pro', effort: 'high' } }
    })

    // Wait for the initial created session (with no turns exchanged yet), then evict before any prompt.
    await eventually(() => {
      expect(chat.headLink()?.origin).toBe('created')
      expect(JSON.parse(chat.headLink()?.handle.resumeCursor ?? '{}')).toMatchObject({
        model: 'gemini-3-flash-low'
      })
    })
    const initialHead = chat.headLink()
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')

    // Reopen fails with -32002 on the unsaved session -> supersedesKey takeover without replaces.
    await chat.sendAndComplete('First turn after unsaved session takeover')
    expect(chat.promptExecutions).toHaveLength(1)
    expect(chat.promptExecutions[0]!.concreteModel).toBe('gemini-3-flash-low')
    expect(chat.headLink()?.supersedesKey).toBeDefined()
    expect(chat.headLink()?.replaces).toBeUndefined()
    expect(chat.headLink()?.handle.nativeId).not.toBe(initialHead?.handle.nativeId)
    expect(JSON.parse(chat.headLink()?.handle.resumeCursor ?? '{}')).toMatchObject({
      model: 'gemini-3-flash-low'
    })
  })

  it('keeps recorded model on an unpinned chat across poisoned replacement', async () => {
    const chat = await createAntigravityRestartRig({
      openBehavior: (openIndex) =>
        openIndex === 0
          ? { initialModel: { model: 'gemini-3-flash', effort: 'low' } }
          : openIndex === 1
            ? { poisonOnPrompt: 1 }
            : { initialModel: { model: 'gemini-3.1-pro', effort: 'high' } }
    })

    await chat.sendAndComplete('Turn 1 unpinned')
    expect(chat.promptExecutions).toHaveLength(1)
    expect(chat.promptExecutions[0]!.concreteModel).toBe('gemini-3-flash-low')

    // Reopen so the session is resumed, then fail with a corrupted thought signature to poison it.
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    const poisonedTurn = chat.rig.send('Turn 2 hits corrupted thought signature', undefined, {
      fence: chat.rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
    expect(await poisonedTurn.result).toMatchObject({ ok: true })
    await eventually(() => {
      expect(chat.agents).toHaveLength(2)
      const session = chat.rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)
      expect(session?.lastEndedChild?.startedFor).toBe(poisonedTurn.id)
      expect(session?.child).toBeNull()
    })

    await chat.sendAndComplete('Turn 3 after poisoned replacement')
    expect(chat.promptExecutions).toHaveLength(2)
    expect(chat.promptExecutions[1]!.concreteModel).toBe('gemini-3-flash-low')
    expect(chat.headLink()?.replaces?.reason).toBe('poisoned')
    expect(JSON.parse(chat.headLink()?.handle.resumeCursor ?? '{}')).toMatchObject({
      model: 'gemini-3-flash-low'
    })
  })

  it('continues in a new session after media passes the budget in one never reopened', async () => {
    const chat = await createAntigravityRestartRig({
      openBehavior: (openIndex) => (openIndex === 0 ? { mediaBudgetOnPrompt: 1 } : {})
    })
    const stuck = chat.rig.send('Turn 1 passes the media budget', undefined, {
      fence: chat.rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
    expect(await stuck.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(
        chat.rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)?.child
      ).toBeNull()
    })
    const stuckSession = chat.headLink()?.handle.nativeId

    await chat.sendAndComplete('Turn 2 after replacement')
    expect(chat.promptExecutions).toMatchObject([{ openIndex: 1 }])
    expect(chat.headLink()?.replaces?.reason).toBe('poisoned')
    expect(chat.headLink()?.handle.nativeId).not.toBe(stuckSession)
  })

  it('fails closed with startFailed when a replacement session returns an empty catalog', async () => {
    const chat = await createAntigravityRestartRig({
      initialMcpNames: ['docs_11111111'],
      openBehavior: (openIndex) =>
        openIndex === 0
          ? { initialModel: { model: 'gemini-3-flash', effort: 'low' } }
          : { emptyCatalog: true }
    })

    await chat.sendAndComplete('Turn 1')
    expect(chat.promptExecutions[0]!.concreteModel).toBe('gemini-3-flash-low')
    const turn1Head = chat.headLink()

    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    chat.setMcpNames([])

    const { items } = await chat.sendExpectReturned('Turn 2 empty catalog')
    expect(chat.promptExecutions).toHaveLength(1)
    expect(chat.agents).toHaveLength(2)
    expect(chat.agents[1]!.frames.some(({ method }) => method === 'session/prompt')).toBe(false)
    expect(chat.headLink()?.handle.nativeId).toBe(turn1Head?.handle.nativeId)
    expect(items).toContainEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          kind: 'status',
          tone: 'error',
          failure: {
            kind: 'startFailed',
            detail: { text: ANTIGRAVITY_LOST_MODELS_MESSAGE, audience: 'person' }
          }
        })
      })
    )
  })

  it('retries a transient loadCodeAssist empty catalog with a fresh agy and sends the first message once', async () => {
    const chat = await createAntigravityRestartRig({
      openBehavior: (openIndex) =>
        openIndex < 2 ? { emptyCatalog: true, logFailure: 'loadCodeAssist-eof' } : {}
    })

    await chat.sendAndComplete('First message after transient EOF')
    expect(chat.agents).toHaveLength(3)
    const [, failed, started] = chat.agents
    for (const refused of [chat.agents[0]!, failed!]) {
      expect(refused.frames.some(({ method }) => method === 'session/prompt')).toBe(false)
    }
    expect(failed!.frames.filter(({ method }) => method === 'session/new')).toHaveLength(1)
    expect(started!.frames.filter(({ method }) => method === 'session/new')).toHaveLength(1)
    const prompts = started!.frames.filter(({ method }) => method === 'session/prompt')
    expect(prompts).toHaveLength(1)
    expect(prompts[0]!.params).toMatchObject({
      prompt: [{ type: 'text', text: 'First message after transient EOF' }]
    })
    expect(chat.promptExecutions).toEqual([expect.objectContaining({ openIndex: 2 })])
  })

  it('does not retry a permanent or permission-denied empty catalog on a new chat', async () => {
    for (const [logFailure, label] of [
      [undefined, 'permanent'],
      ['permission-denied', 'permission']
    ] as const) {
      const chat = await createAntigravityRestartRig({
        openBehavior: () => ({ emptyCatalog: true, ...(logFailure ? { logFailure } : {}) })
      })
      const { items } = await chat.sendExpectReturned(`First message ${label} empty catalog`)
      expect(chat.agents).toHaveLength(2)
      expect(chat.agents[0]!.frames.some(({ method }) => method === 'session/prompt')).toBe(false)
      expect(chat.promptExecutions).toHaveLength(0)
      expect(items).toContainEqual(
        expect.objectContaining({
          body: expect.objectContaining({
            kind: 'status',
            tone: 'error',
            failure: {
              kind: 'startFailed',
              detail: { text: ANTIGRAVITY_LOST_MODELS_MESSAGE, audience: 'person' }
            }
          })
        })
      )
    }
  })

  it('old data: chats with historical mcp-servers-changed in lossKeys keep their model on later reopens and do not strip unlisted pinned models', async () => {
    const chat = await createAntigravityRestartRig({
      initialMcpNames: ['docs_11111111'],
      openBehavior: (openIndex) =>
        openIndex === 0
          ? { initialModel: { model: 'gemini-3-flash', effort: 'low' } }
          : { initialModel: { model: 'gemini-3.1-pro', effort: 'high' } }
    })

    // Turn 1 -> Turn 2 creates a historical mcp-servers-changed entry in providerHandleChain.
    await chat.sendAndComplete('Turn 1')
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    chat.setMcpNames([])
    await chat.sendAndComplete('Turn 2 replaces for MCP')
    expect(chat.headLink()?.replaces?.reason).toBe('mcp-servers-changed')
    expect(chat.promptExecutions[1]!.concreteModel).toBe('gemini-3-flash-low')

    // Turn 3: later reopen on a chat whose lossKeys already contain mcp-servers-changed keeps gemini-3-flash-low.
    expect(
      chat.rig.store
        .getRecord(HOST_TEST_SESSION)!
        .providerHandleChain.some((link) => link.replaces?.reason === 'mcp-servers-changed')
    ).toBe(true)
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    await chat.sendAndComplete('Turn 3 later reopen with historical lossKeys')
    expect(chat.promptExecutions).toHaveLength(3)
    expect(chat.promptExecutions[2]!.concreteModel).toBe('gemini-3-flash-low')

    // Turn 4: pinned unlisted model on that same chat is NOT silently stripped to default.
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    const turn4 = chat.rig.send('Turn 4 pinned unlisted on historical lossKeys', undefined, {
      carried: { model: 'gemini-4-neon', effort: 'high' },
      fence: chat.rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
    expect(await turn4.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(turn4.id)).toMatchObject({
        dispatchState: 'rejected'
      })
    })
    expect(chat.promptExecutions).toHaveLength(3)
    expect(
      chat.agents
        .slice(3)
        .some((agent) => agent.frames.some(({ method }) => method === 'session/prompt'))
    ).toBe(false)
    expect(
      chat.agents
        .slice(3)
        .some((agent) =>
          agent.frames.some(
            ({ method, params }) =>
              method === 'session/set_config_option' &&
              typeof params === 'object' &&
              params !== null &&
              'configId' in params &&
              params.configId === 'model' &&
              'value' in params &&
              params.value === 'gemini-4-neon'
          )
        )
    ).toBe(true)
  })
})
