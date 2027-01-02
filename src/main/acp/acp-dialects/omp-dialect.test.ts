import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { initializeAcpStructuredSession } from '../session/start/acp-structured-handshake'
import { routeAcpSessionEvent } from '../timeline/acp-session-event-routing'

const sessionIdParamsSchema = z.object({ sessionId: z.string() })
const promptParamsSchema = z.object({
  sessionId: z.string(),
  prompt: z.array(z.object({ type: z.string(), text: z.string().optional() }))
})

type ModelProbeReply =
  | string
  | { error: { code: number; message: string; data?: unknown } }
  | { stopReason: string }
  | { hang: true }

type ReopenOptions = {
  picked?: string
  version?: string
  launchVersion?: string
  modelReply?: ModelProbeReply
  optionWriteTimeoutMs?: number
  lateChunkOnClose?: string
}

/** Reopens a chat whose saved model cannot be restored while a new session lists `listed`. */
async function reopen(
  savedModel: string,
  listed: string[],
  reopenOptions: ReopenOptions = {}
): Promise<{
  error: unknown
  closed: string[]
  cancelled: string[]
  prompts: string[]
  journaledEvents: unknown[]
  commandReplyAfter: string | null
}> {
  const { picked, version, launchVersion, modelReply, optionWriteTimeoutMs, lateChunkOnClose } =
    reopenOptions
  const spec = acpLaunchSpecFor('omp')!
  const agent = new AcpScriptedAgent()
  const closed: string[] = []
  const cancelled: string[] = []
  const prompts: string[] = []
  const journaledEvents: unknown[] = []
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: 1,
      ...(version !== undefined ? { agentInfo: { name: 'omp', version } } : {}),
      agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } }
    })
  )
  agent.on('session/load', (frame) =>
    agent.fail(frame, -32603, 'Internal error', {
      details: `Could not restore model ${savedModel}`
    })
  )
  const modelOption = (currentValue: string) => ({
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue,
    options: listed.map((value) => ({ value, name: value }))
  })
  agent.on('session/new', (frame) =>
    agent.reply(frame, {
      sessionId: 'replacement',
      configOptions: listed.length ? [modelOption(listed[0])] : []
    })
  )
  agent.on('session/cancel', (frame) => {
    const parsed = sessionIdParamsSchema.safeParse(frame.params)
    if (parsed.success) {
      cancelled.push(parsed.data.sessionId)
    }
  })
  agent.on('session/close', (frame) => {
    const parsed = sessionIdParamsSchema.safeParse(frame.params)
    if (parsed.success) {
      closed.push(parsed.data.sessionId)
      if (lateChunkOnClose) {
        agent.notify('session/update', {
          sessionId: parsed.data.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: lateChunkOnClose }
          }
        })
      }
    }
    agent.reply(frame, {})
  })
  agent.on('session/prompt', (frame) => {
    const params = promptParamsSchema.parse(frame.params)
    const text = params.prompt.map((block) => block.text ?? '').join('')
    prompts.push(text)
    if (typeof modelReply === 'object' && 'hang' in modelReply) {
      return
    }
    if (modelReply === undefined) {
      agent.fail(frame, -32601, 'Method not found')
      return
    }
    if (typeof modelReply === 'object' && 'error' in modelReply) {
      agent.fail(frame, modelReply.error.code, modelReply.error.message, modelReply.error.data)
      return
    }
    if (typeof modelReply === 'object' && 'stopReason' in modelReply) {
      agent.reply(frame, { stopReason: modelReply.stopReason })
      return
    }
    agent.notify('session/update', {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: modelReply }
      }
    })
    agent.reply(frame, { stopReason: 'end_turn' })
  })
  const cwd = tmpdir()
  const connection = new FakeAcpChild({ command: 'omp', args: [], cwd, env: {} }, {}, agent)
  const options = new AcpStructuredOptions(spec.dialect)
  let activeLane: {
    dispose: () => void
    apply: (events: unknown[]) => void
    agentTurn: { finish: () => void }
    translator: {
      providerSessionId: string
      context: { hidden: { withholds: () => boolean } }
      finishLoad: () => void
      contextModels: () => []
      sessionEvent: (event: unknown) => unknown[]
    }
  } | null = null
  connection.subscribe((event) => {
    if (!activeLane) {
      return
    }
    routeAcpSessionEvent(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the routing members above are read.
      { lane: activeLane, options, connection } as unknown as Parameters<
        typeof routeAcpSessionEvent
      >[0],
      event,
      0
    )
  })
  const createLane = (providerSessionId: string) => {
    activeLane = {
      dispose: () => {},
      apply: (events) => {
        journaledEvents.push(...events)
      },
      agentTurn: { finish: () => {} },
      translator: {
        providerSessionId,
        context: { hidden: { withholds: () => false } },
        finishLoad: () => {},
        contextModels: () => [],
        sessionEvent: (event) => [event]
      }
    }
    return activeLane
  }
  const input = {
    acquire: {
      identity: { sessionId: 'chat-1' },
      permissionMode: 'own',
      options: picked ? { model: picked } : undefined
    },
    signal: new AbortController().signal,
    deps: {
      ...(optionWriteTimeoutMs !== undefined ? { optionWriteTimeoutMs } : {}),
      mintLinkId: () => {
        throw new Error('the replacement was linked')
      }
    },
    launch: {
      spec,
      cwd,
      env: {},
      ...(launchVersion !== undefined ? { version: launchVersion } : {}),
      resume: { sessionId: 'saved', key: 'k', mayBeUnsaved: async () => false, lossKeys: [] }
    },
    connection,
    options,
    child: { ended: false, closeRequested: false, journalClosed: null, connection, spec, options },
    abandoned: () => false,
    lanes: {
      create: createLane,
      clear: () => {
        activeLane = null
      },
      finishLoad: () => null
    }
  }
  let error: unknown
  try {
    await initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start ends at the link mint, so only the members above are read.
      input as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
    )
  } catch (caught) {
    error = caught
  } finally {
    agent.close()
  }
  return {
    error,
    closed,
    cancelled,
    prompts,
    journaledEvents,
    commandReplyAfter: options.commandReply
  }
}

it('keeps the saved session while its model may work again', async () => {
  const saved = 'anthropic/claude-opus-5-5'
  const signedOut = { name: 'AcpAuthRequiredError' }
  const kept = { name: 'AgentSessionStartFailure' }

  expect((await reopen(saved, ['openai/gpt-5'])).error).toMatchObject(signedOut)
  expect((await reopen(saved, [], { picked: 'openai/gpt-5' })).error).toMatchObject(signedOut)
  expect((await reopen(saved, ['openai/gpt-5'], { picked: saved })).error).toMatchObject(signedOut)
  expect((await reopen(`${saved}@host:high`, [saved])).error).toMatchObject(kept)
})

it('distinguishes a removed provider model from a signed-out provider via /model', async () => {
  const removed = 'custom-gw/my-model'
  const signedOutModel = 'anthropic/claude-opus-5-5'
  const version = '19.3.0'
  const signedOut = { name: 'AcpAuthRequiredError' }
  const kept = { name: 'AgentSessionStartFailure' }
  const linked = { message: 'the replacement was linked' }

  // Removed provider's last model with another working provider: replacement stands, no sign-in error.
  const removedOpen = await reopen(removed, ['openai/gpt-5'], {
    version,
    modelReply: `Unknown model: ${removed}. Use ACP session/setModel.`
  })
  expect(removedOpen.error).toMatchObject(linked)
  expect(removedOpen.prompts).toEqual([`/model ${removed}`])
  expect(removedOpen.closed).toEqual([])
  expect(removedOpen.journaledEvents).toEqual([])
  expect(removedOpen.commandReplyAfter).toBeNull()

  // Stale removed model choice carried on cold send/retry also avoids false sign-in error.
  const stalePick = await reopen(removed, ['openai/gpt-5'], {
    picked: removed,
    version,
    modelReply: `Unknown model: ${removed}. Use ACP session/setModel.`
  })
  expect(stalePick.error).toMatchObject(linked)
  expect(stalePick.closed).toEqual([])

  // Empty agentInfo.version falls back to launch.version.
  const launchVersionFallback = await reopen(removed, ['openai/gpt-5'], {
    version: '',
    launchVersion: version,
    modelReply: `Unknown model: ${removed}. Use ACP session/setModel.`
  })
  expect(launchVersionFallback.error).toMatchObject(linked)
  expect(launchVersionFallback.prompts).toEqual([`/model ${removed}`])

  // Signed-out provider still keeps the saved session and asks for sign-in (PR #83333).
  const signedOutOpen = await reopen(signedOutModel, ['openai/gpt-5'], {
    version,
    modelReply: `Failed to set model: No API key for ${signedOutModel}`
  })
  expect(signedOutOpen.error).toMatchObject(signedOut)
  expect(signedOutOpen.prompts).toEqual([`/model ${signedOutModel}`])
  expect(signedOutOpen.closed).toEqual(['replacement'])
  expect(signedOutOpen.journaledEvents).toEqual([])
  expect(signedOutOpen.commandReplyAfter).toBeNull()

  // Direct No API key RPC error from the probe also reports sign-in required for the saved provider.
  const signedOutRpcError = await reopen(signedOutModel, ['openai/gpt-5'], {
    version,
    modelReply: {
      error: {
        code: -32603,
        message: 'Internal error',
        data: { details: `No API key found for ${signedOutModel}.` }
      }
    }
  })
  expect(signedOutRpcError.error).toMatchObject(signedOut)
  expect(signedOutRpcError.closed).toEqual(['replacement'])

  // Non-"Unknown model" failures keep the saved session conservatively instead of replacing it.
  const nonUnlistedFailure = await reopen(signedOutModel, ['openai/gpt-5'], {
    version,
    modelReply: 'Failed to set model: OAuth token expired'
  })
  expect(nonUnlistedFailure.error).toMatchObject(kept)
  expect(nonUnlistedFailure.closed).toEqual(['replacement'])

  // Removed provider with no other available models keeps the saved session without blaming sign-in.
  const removedNoAlternatives = await reopen(removed, [], {
    version,
    modelReply: `Unknown model: ${removed}. Use ACP session/setModel.`
  })
  expect(removedNoAlternatives.error).toMatchObject(kept)
  expect(removedNoAlternatives.closed).toEqual(['replacement'])

  // Any /model switch (same provider or cross-provider match) keeps the saved session and closes replacement.
  const becameAvailable = await reopen(signedOutModel, ['openai/gpt-5'], {
    version,
    modelReply: `Model set to ${signedOutModel}.`
  })
  expect(becameAvailable.error).toMatchObject(kept)
  expect(becameAvailable.closed).toEqual(['replacement'])

  const crossProviderApplied = await reopen(
    signedOutModel,
    ['openai/gpt-5', `openrouter/${signedOutModel}`],
    {
      version,
      modelReply: `Model set to openrouter/${signedOutModel}.`
    }
  )
  expect(crossProviderApplied.error).toMatchObject(kept)
  expect(crossProviderApplied.closed).toEqual(['replacement'])

  // Cross-provider No API key refusal does not misattribute sign-in to the saved provider.
  const crossProviderNoKey = await reopen('my-org/llama-3', ['openai/gpt-5'], {
    version,
    modelReply: 'Failed to set model: No API key for openrouter/my-org/llama-3'
  })
  expect(crossProviderNoKey.error).toMatchObject(kept)
  expect(crossProviderNoKey.closed).toEqual(['replacement'])

  // Inconclusive probe (non-end_turn) keeps the saved session conservatively without blaming sign-in.
  const inconclusive = await reopen(removed, ['openai/gpt-5'], {
    version,
    modelReply: { stopReason: 'cancelled' }
  })
  expect(inconclusive.error).toMatchObject(kept)
  expect(inconclusive.closed).toEqual(['replacement'])

  // Timed-out probe cancels the prompt, keeps saved session, and leaks no late chunks into the journal.
  const timedOut = await reopen(removed, ['openai/gpt-5'], {
    version,
    modelReply: { hang: true },
    optionWriteTimeoutMs: 30,
    lateChunkOnClose: 'Unknown model: late-chunk'
  })
  expect(timedOut.error).toMatchObject(kept)
  expect(timedOut.cancelled).toEqual(['replacement'])
  expect(timedOut.closed).toEqual(['replacement'])
  expect(timedOut.journaledEvents).toEqual([])
  expect(timedOut.commandReplyAfter).toBeNull()

  // OMP < 19.3.0 (before session/new awaits provider discovery) skips probing and falls back to sign-in.
  const preDiscoveryOmp = await reopen(signedOutModel, ['openai/gpt-5'], { version: '19.2.9' })
  expect(preDiscoveryOmp.error).toMatchObject(signedOut)
  expect(preDiscoveryOmp.prompts).toEqual([])
  expect(preDiscoveryOmp.closed).toEqual(['replacement'])
})
