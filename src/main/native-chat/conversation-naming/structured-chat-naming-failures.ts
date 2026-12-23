import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { ownRetainedString } from '../../../shared/text/own-retained-string'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import {
  formatAgentGenerationFailureOutputForDisplay,
  type AgentGenerationFailureOutput
} from '../../text-generation/failures/agent-failure-output'
import type { StructuredChatNamingFailure } from '../agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredChatNameGeneration } from './structured-chat-naming-types'

const NAMING_ERROR_LIMIT = 1024
const FAILURE_OUTPUT_ENTRIES = 32

export type NamingRunFailure = Exclude<StructuredChatNameGeneration, null | { name: string }>

export function createStructuredChatNamingFailures(deps: {
  now: () => number
  contextId: (chat: AgentSessionRecord) => string | null
  currentContext: (sessionId: string, context: string | null) => boolean
  refresh: (workspaceId: string, sessionId: string) => void
}) {
  const failures = new Map<
    string,
    { context: string | null; failure: StructuredChatNamingFailure }
  >()
  const failureOutputs = new Map<string, AgentGenerationFailureOutput>()
  const failure = (sessionId: string) => {
    const entry = failures.get(sessionId)
    return entry && deps.currentContext(sessionId, entry.context) ? entry.failure : undefined
  }
  return {
    failure,
    failureOutput: (sessionId: string) => {
      const output = failure(sessionId) ? failureOutputs.get(sessionId) : undefined
      return output ? formatAgentGenerationFailureOutputForDisplay(output) : null
    },
    forget: (sessionId: string) => {
      failures.delete(sessionId)
      failureOutputs.delete(sessionId)
    },
    fail: (record: AgentSessionRecord, forName: string, runFailure: NamingRunFailure) => {
      const message = ownRetainedString(sliceAtCodeUnitLimit(runFailure.error, NAMING_ERROR_LIMIT))
      const failedAt = Math.max(
        deps.now(),
        (failures.get(record.sessionId)?.failure.failedAt ?? 0) + 1
      )
      failures.set(record.sessionId, {
        context: deps.contextId(record),
        failure: { message, failedAt, forName, messageCode: runFailure.errorCode }
      })
      failureOutputs.delete(record.sessionId)
      if (runFailure.failureOutput) {
        failureOutputs.set(record.sessionId, runFailure.failureOutput)
        for (const oldest of failureOutputs.keys()) {
          if (failureOutputs.size <= FAILURE_OUTPUT_ENTRIES) {
            break
          }
          failureOutputs.delete(oldest)
        }
      }
      deps.refresh(record.location.workspaceId, record.sessionId)
    }
  }
}
