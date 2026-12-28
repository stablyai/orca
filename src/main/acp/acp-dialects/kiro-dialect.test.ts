import { expect, it } from 'vitest'
import { AgentModelCatalogUnavailableError } from '../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { signedOutAsUnavailable } from '../discovery/acp-listing-signed-out'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpSessionRuntime } from '../protocol/acp-session-runtime'
import { reopenAcpSession } from '../session/start/acp-session-reopen-failure'
import { AcpAgentError, AcpAuthRequiredError } from '../transport/acp-errors'
import { GENERIC_ACP_DIALECT, type AcpDialect } from './acp-dialect'
import { KIRO_ACP_DIALECT } from './kiro-dialect'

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
