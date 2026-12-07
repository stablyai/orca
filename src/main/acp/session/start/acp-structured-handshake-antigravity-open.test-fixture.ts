// The Antigravity chat open the handshake tests drive: a scripted agent, a fake child and a lane.
import { tmpdir } from 'node:os'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { initializeAcpStructuredSession } from './acp-structured-handshake'
import { FakeAcpChild } from '../../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../../process/testing/acp-scripted-agent.test-support'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import type { AcpStructuredChild } from '../children/acp-structured-child'

export async function openAntigravityChat(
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
    /** The saved session can't be resumed, so this start replaces it as restore-failed. */
    resumeFails?: true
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
    input.resumeFails
      ? agent.fail(frame, -32603, 'Internal error', { details: 'session not found' })
      : agent.reply(frame, {
          models: { currentModelId: input.currentModelId ?? savedModel, availableModels }
        })
  )
  agent.on('session/new', (frame) =>
    agent.reply(frame, {
      sessionId: providerSessionId,
      models: { currentModelId: available, availableModels }
    })
  )
  // A model written back at start (a restore after a sign-in change) is taken.
  agent.on('session/set_model', (frame) => agent.reply(frame, {}))
  agent.on('session/set_config_option', (frame) => agent.reply(frame, { configOptions: [] }))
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
