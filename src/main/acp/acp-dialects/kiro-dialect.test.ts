import { expect, it } from 'vitest'
import { isAdmissibleAgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage-schema'
import { AgentModelCatalogUnavailableError } from '../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { signedOutAsUnavailable } from '../discovery/acp-listing-signed-out'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { acpSessionSlashCommand } from '../options/acp-session-slash-command'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpSessionRuntime } from '../protocol/acp-session-runtime'
import { reopenAcpSession } from '../session/start/acp-session-reopen-failure'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError, AcpAuthRequiredError } from '../transport/acp-errors'
import { GENERIC_ACP_DIALECT, type AcpDialect } from './acp-dialect'
import { KIRO_ACP_DIALECT } from './kiro-dialect'

it('classifies Kiro ACP skills separately from bundled custom agents', () => {
  expect(
    acpSessionSlashCommand(
      {
        name: 'tdd',
        description: 'Run test-driven workflow',
        input: { hint: 'optional context' },
        _meta: { kiro: { type: 'skill', resource: { resourceType: 'skill' } } }
      },
      KIRO_ACP_DIALECT,
      false
    )
  ).toEqual({
    name: 'tdd',
    kind: 'skill',
    description: 'Run test-driven workflow',
    argumentHint: 'optional context'
  })

  expect(
    acpSessionSlashCommand(
      {
        name: 'general-task-execution',
        description: 'General-purpose sub-agent',
        input: { hint: 'task to delegate' },
        _meta: { kiro: { type: 'custom-agent', resource: { resourceType: 'agent' } } }
      },
      KIRO_ACP_DIALECT,
      false
    )
  ).toEqual({
    name: 'general-task-execution',
    kind: 'command',
    description: 'General-purpose sub-agent',
    argumentHint: 'task to delegate'
  })
})

it("persists Kiro V3's context share, which it states only as a percentage", () => {
  const lane = new AcpTimelineTranslator({ sessionId: 'sess-1', dialect: KIRO_ACP_DIALECT })
  const info = (kiro: unknown) => ({
    sessionId: 'sess-1',
    update: { sessionUpdate: 'session_info_update', _meta: { kiro } }
  })
  // Shape kiro-cli 3.8.1 sends after session/new, breakdown trimmed.
  const captured = info({
    contextUsage: { usagePercentage: 0.9, summarizationThreshold: 80 },
    breakdown: {
      tools: { tokens: 5316, percent: 0.5 },
      yourPrompts: { tokens: 4401, percent: 0.4 }
    },
    kind: 'context_usage',
    usagePercentage: 0.9,
    summarizationThreshold: 80
  })
  const usages = [
    captured,
    info({ kind: 'context_usage', usagePercentage: 1.4 }),
    info({ kind: 'display_error', contextUsage: {}, usagePercentage: 95, message: 'boom' }),
    info({ contextUsage: { usagePercentage: 12.5 } })
  ]
    .flatMap((params, index) => lane.notification('session/update', params, index + 1))
    .flatMap((event) => (event.type === 'context.usage' ? [event.usage] : []))
  expect(usages).toEqual([
    { used: { kind: 'percentage', percentage: 1, capturedAt: 1 } },
    { used: { kind: 'percentage', percentage: 13, capturedAt: 4 } }
  ])
  expect(isAdmissibleAgentSessionContextUsage(usages[0])).toBe(true)

  // Replay during session/load coalesces to one event on finishLoad, rejects overlapping prompts, and keeps dedupe across repeated finishLoad calls.
  const replayed = new AcpTimelineTranslator({ sessionId: 'sess-1', dialect: KIRO_ACP_DIALECT })
  replayed.beginLoad()
  expect(() => replayed.openPrompt('msg-1', 10)).toThrow('ACP prompt overlaps a prompt or load')
  const duringLoad = [info({ kind: 'context_usage', usagePercentage: 20 }), captured].flatMap(
    (params, index) => replayed.notification('session/update', params, index + 10)
  )
  expect(duringLoad).toEqual([])
  expect(replayed.finishLoad()).toEqual([
    {
      type: 'context.usage',
      usage: { used: { kind: 'percentage', percentage: 1, capturedAt: 11 } },
      join: { thread: 'sess-1' }
    }
  ])
  expect(replayed.finishLoad()).toEqual([])
  expect(replayed.notification('session/update', captured, 12)).toEqual([])
})

it('treats Kiro -32000 model errors with retryErrorType as provider errors rather than sign-out', async () => {
  async function settlePromptError(
    dialect: AcpDialect,
    message: string,
    data?: unknown
  ): Promise<{ error: unknown; authAnswers: boolean[] }> {
    const agent = new AcpScriptedAgent()
    const authAnswers: boolean[] = []
    agent.on('initialize', (frame) => agent.reply(frame, { protocolVersion: ACP_PROTOCOL_VERSION }))
    agent.on('session/new', (frame) => agent.reply(frame, { sessionId: 'sess-1' }))
    agent.on('session/prompt', (frame) => agent.fail(frame, -32000, message, data))
    const runtime = new AcpSessionRuntime(agent.stdout, agent.stdin, {
      nonAuthServerError: dialect.nonAuthServerError,
      onAuthAnswered: (signedIn) => authAnswers.push(signedIn)
    })
    try {
      await runtime.start({ cwd: '/workspace', mcpServers: [] })
      authAnswers.length = 0
      const error = await runtime
        .prompt([{ type: 'text', text: 'hello' }])
        .catch((caught: unknown) => caught)
      return { error, authAnswers }
    } finally {
      runtime.close()
      agent.close()
    }
  }

  const connectionResetData = {
    errorType: 'ServerConnectionResetError',
    retryErrorType: 'connection_reset'
  }
  const connectionResetMessage = 'Your connection was interrupted. Please try again in a moment.'

  // Kiro model/connection error on -32000 stays AcpAgentError and does not report signed-out.
  const modelError = await settlePromptError(
    KIRO_ACP_DIALECT,
    connectionResetMessage,
    connectionResetData
  )
  expect(modelError.error).toBeInstanceOf(AcpAgentError)
  expect(modelError.error).not.toBeInstanceOf(AcpAuthRequiredError)
  expect(modelError.authAnswers).toEqual([])

  // Listing sign-out check agrees: Kiro model error is rethrown, not mapped to notSignedIn.
  const listingAnswers: boolean[] = []
  let listingCaught: unknown
  try {
    signedOutAsUnavailable(KIRO_ACP_DIALECT, (s) => listingAnswers.push(s))(modelError.error)
  } catch (caught) {
    listingCaught = caught
  }
  expect(listingCaught).toBe(modelError.error)
  expect(listingAnswers).toEqual([])

  // Reopening a saved Kiro chat on a matching -32000 model error keeps the saved session instead of replacing it.
  const reopenAgent = new AcpScriptedAgent()
  const reopenChild = new FakeAcpChild(
    { command: 'kiro-cli', args: ['acp'], cwd: '/workspace', env: {} },
    { nonAuthServerError: KIRO_ACP_DIALECT.nonAuthServerError },
    reopenAgent
  )
  try {
    const reopenOutcome = await reopenAcpSession({
      resume: {
        sessionId: 'sess-saved',
        key: 'session_id:sess-saved',
        mayBeUnsaved: async () => false,
        lossKeys: []
      },
      dialect: KIRO_ACP_DIALECT,
      cwd: '/workspace',
      initialized: { protocolVersion: ACP_PROTOCOL_VERSION },
      connection: reopenChild,
      assertStarting: () => {},
      abandoned: () => false,
      signal: new AbortController().signal,
      now: () => 100,
      warn: () => {},
      reopenIn: () => Promise.reject(modelError.error)
    }).catch((caught: unknown) => caught)
    expect(reopenOutcome).toBeInstanceOf(AgentSessionStartFailure)
    if (reopenOutcome instanceof AgentSessionStartFailure) {
      expect(reopenOutcome.cause).toBe(modelError.error)
    }
  } finally {
    await reopenChild.close()
    reopenAgent.close()
  }

  // Genuine Kiro sign-outs (missing retryErrorType, or ModelRegistryUnauthenticatedError) stay AcpAuthRequiredError.
  for (const signOutCase of [
    { message: 'Authentication required', data: undefined },
    {
      message: 'Unauthenticated',
      data: { errorType: 'ModelRegistryUnauthenticatedError', retryErrorType: 'unauthenticated' }
    }
  ]) {
    const authError = await settlePromptError(
      KIRO_ACP_DIALECT,
      signOutCase.message,
      signOutCase.data
    )
    expect(authError.error).toBeInstanceOf(AcpAuthRequiredError)
    expect(authError.authAnswers).toEqual([false])

    const authListingAnswers: boolean[] = []
    expect(() =>
      signedOutAsUnavailable(KIRO_ACP_DIALECT, (s) => authListingAnswers.push(s))(
        new AcpAgentError(-32000, signOutCase.message, signOutCase.data)
      )
    ).toThrow(AgentModelCatalogUnavailableError)
    expect(authListingAnswers).toEqual([false])
  }

  // The exception is Kiro-only: other dialects still treat -32000 with retryErrorType as auth-required.
  const genericError = await settlePromptError(
    GENERIC_ACP_DIALECT,
    connectionResetMessage,
    connectionResetData
  )
  expect(genericError.error).toBeInstanceOf(AcpAuthRequiredError)
  expect(genericError.authAnswers).toEqual([false])
})
