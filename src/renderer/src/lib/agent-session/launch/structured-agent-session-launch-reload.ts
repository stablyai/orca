import {
  findStructuredAgentSessionPendingSend,
  getStructuredAgentSessionPendingSends,
  publishStructuredAgentSessionSends
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import { restoreStructuredAgentSessionLaunchIntent } from './structured-agent-session-launch-intent'
import type { StructuredAgentSessionLaunchIntent } from './structured-agent-session-launch-intent'
import { StructuredAgentSessionOwnerUnresolvedError } from './structured-agent-session-launch-errors'
import {
  createStructuredLaunchCallerGroup,
  type StructuredLaunchCallerGroup
} from './structured-agent-session-launch-callers'

import { structuredLaunchIdentity } from './structured-agent-session-launch-registry'
import {
  setStructuredLaunchState,
  type StructuredLaunchState
} from './structured-agent-session-launch-state-store'
import { readStructuredAgentLaunchRecord } from './structured-agent-session-launch-persistence'
import { setLaunchClaudeAccount } from './structured-launch-claude-account'

import {
  initialStructuredLaunchSelection,
  structuredLaunchSelectionController
} from './structured-agent-session-launch-options'

export function restorePersistedStructuredLaunchState(
  worktreeId: string,
  sessionId: string
): StructuredLaunchState | undefined {
  const record = readStructuredAgentLaunchRecord(sessionId)
  if (!record) {
    return undefined
  }
  let intent: StructuredAgentSessionLaunchIntent
  try {
    intent = restoreStructuredAgentSessionLaunchIntent({
      worktreeId,
      executionHostId: record.executionHostId,
      sessionId: record.sessionId,
      agent: record.agent,
      clientOperationId: record.clientOperationId,
      payloadFingerprint: record.payloadFingerprint,
      expectedRuntimeFence: record.expectedRuntimeFence,
      ...(record.resumeFrom ? { resumeFrom: record.resumeFrom } : {}),
      ...(record.forkFrom ? { forkFrom: record.forkFrom } : {}),
      ...(record.tabId ? { tabId: record.tabId } : {}),
      ...(record.seedOptions ? { seedOptions: record.seedOptions } : {}),
      ...(record.firstMessage ? { firstMessage: record.firstMessage } : {}),
      ...(record.optionsMode ? { optionsMode: record.optionsMode } : {}),
      ...(record.options ? { options: record.options } : {}),
      ...(record.claudeAccount ? { claudeAccount: record.claudeAccount } : {}),
      ...(record.explicitLaunchOptions
        ? { explicitLaunchOptions: record.explicitLaunchOptions }
        : {}),
      ...(record.createMessageSupport === undefined
        ? {}
        : { createMessageSupport: record.createMessageSupport })
    })
  } catch (error) {
    // A record naming a host no runtime serves cannot be retried anywhere.
    if (error instanceof StructuredAgentSessionOwnerUnresolvedError) {
      return undefined
    }
    throw error
  }
  // Saved openings are passive correlation; reading them never resubmits their envelope.
  const callers: StructuredLaunchCallerGroup = createStructuredLaunchCallerGroup({ kind: 'retry' })
  const state: StructuredLaunchState = {
    identity: structuredLaunchIdentity(worktreeId, record.agent, record),
    intent: {
      ...intent,
      ...(record.surfaceAddress ? { surfaceAddress: record.surfaceAddress } : {})
    },
    promptDelivery: 'draft',
    promise: Promise.resolve({ sessionId: record.sessionId, fence: 0 }),
    visibilityUnknown: record.lifecycle !== 'failed',
    ...(record.firstMessage && record.lifecycle !== 'failed'
      ? { operationEnded: true as const }
      : {}),
    cancelled: false,
    onVisibilityChanged: undefined,
    callers,
    selection: initialStructuredLaunchSelection(intent)
  }
  callers.outcome = record.lifecycle === 'failed' ? 'failed' : 'unknown'
  callers.failedAt = record.failedAt
  structuredLaunchSelectionController(state)
  // A prepared create's account too: retrying it rebuilds the create from the pending account.
  const claudeAccount = state.intent.createPrepared
    ? record.claudeAccount
    : record.pendingClaudeAccount
  if (claudeAccount) {
    setLaunchClaudeAccount(sessionId, claudeAccount)
  }
  setStructuredLaunchState(state)
  if (
    record.firstMessage &&
    record.lifecycle !== 'failed' &&
    !findStructuredAgentSessionPendingSend(sessionId, record.firstMessage.clientMessageId)
  ) {
    publishStructuredAgentSessionSends(sessionId, {
      entries: [
        {
          sessionId,
          clientMessageId: record.firstMessage.clientMessageId,
          body: record.firstMessage.body,
          previewUris: [],
          queuedAt: Date.now(),
          phase: 'unconfirmed',
          issued: true,
          ...(record.options ? { options: record.options } : {})
        },
        ...getStructuredAgentSessionPendingSends(sessionId)
      ]
    })
  }
  return state
}
