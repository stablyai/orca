import { expect, it } from 'vitest'
import { isAdmissibleAgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage-schema'
import { AgentModelCatalogUnavailableError } from '../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'
import { signedOutAsUnavailable } from '../discovery/acp-listing-signed-out'
import { PromptResponseSchema } from '../generated/acp-protocol.generated'
import { acpSessionSlashCommand } from '../options/acp-session-slash-command'
import { settleAcpSessionCall } from '../protocol/acp-session-call'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError, AcpAuthRequiredError } from '../transport/acp-errors'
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

function settleKiroError(error: AcpAgentError): { caught: unknown; answered: boolean[] } {
  const answered: boolean[] = []
  try {
    settleAcpSessionCall(
      'session/prompt',
      PromptResponseSchema,
      (signedIn) => answered.push(signedIn),
      undefined,
      undefined,
      KIRO_ACP_DIALECT
    )({ error })
  } catch (caught) {
    return { caught, answered }
  }
  throw new Error('expected the session call to reject')
}

it('does not treat a Kiro model transport error as a sign-out', () => {
  const reset = new AcpAgentError(
    -32000,
    'Your connection was interrupted. Please try again in a moment.',
    { errorType: 'ServerConnectionResetError', retryErrorType: 'RetryableError' }
  )
  const settled = settleKiroError(reset)
  expect(settled.caught).toBe(reset)
  expect(settled.caught).not.toBeInstanceOf(AcpAuthRequiredError)
  expect(settled.answered).toEqual([])
  expect(KIRO_ACP_DIALECT.reopenRefusedKeepSession?.(reset)).toBe(true)

  const auth = new AcpAgentError(-32000, 'Authentication required')
  const signedOut = settleKiroError(auth)
  expect(signedOut.caught).toBeInstanceOf(AcpAuthRequiredError)
  expect(signedOut.answered).toEqual([false])
  expect(KIRO_ACP_DIALECT.reopenRefusedKeepSession?.(auth)).toBe(false)

  const registry = new AcpAgentError(-32000, 'Authentication required', {
    errorType: 'ModelRegistryUnauthenticatedError',
    retryErrorType: 'NonRetryableError'
  })
  const registrySettled = settleKiroError(registry)
  expect(registrySettled.caught).toBeInstanceOf(AcpAuthRequiredError)
  expect(registrySettled.answered).toEqual([false])
})

it('does not report a Kiro model error as signed out while listing models', () => {
  const answered: boolean[] = []
  const fail = signedOutAsUnavailable(KIRO_ACP_DIALECT, (signedIn) => answered.push(signedIn))
  const reset = new AcpAgentError(
    -32000,
    'Your connection was interrupted. Please try again in a moment.',
    { errorType: 'ServerConnectionResetError', retryErrorType: 'RetryableError' }
  )
  let thrown: unknown
  try {
    fail(reset)
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBe(reset)
  expect(answered).toEqual([])

  const auth = new AcpAgentError(-32000, 'Authentication required')
  try {
    fail(auth)
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(AgentModelCatalogUnavailableError)
  expect(answered).toEqual([false])
})
