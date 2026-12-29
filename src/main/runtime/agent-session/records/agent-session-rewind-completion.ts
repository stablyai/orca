import {
  cancelAgentSessionUsageLimitContinue,
  type UsageLimitContinueIdentity
} from '#shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import {
  portableRewindContextId,
  type AgentSessionRewindRecord
} from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionStoreState } from './agent-session-store-state'
import { withoutAgentSessionInstructionsKey } from './agent-session-instructions-receipt'
import { settleAgentSessionOperationInto } from '../ownership/agent-session-operation-admission'
import {
  agentSessionProviderHandleChainHead,
  appendAgentSessionProviderHandleLink
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleKey } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionProviderHandleLinkId } from '../ownership/agent-session-provider-handle-link-id'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'

function rewindProviderChain(
  record: AgentSessionRecord,
  rewind: AgentSessionRewindRecord,
  fence: number
) {
  const fork = rewind.providerFork
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  if (!fork?.materialized || head?.nativeId === fork.sessionId) {
    return record.providerHandleChain
  }
  if (!head || head.nativeId !== fork.replacesSessionId) {
    throw new Error('agent_session_rewind:stale-provider')
  }
  return appendAgentSessionProviderHandleLink(record.providerHandleChain, {
    linkId: agentSessionProviderHandleLinkId('rewind', fence, fork.sessionId),
    handle: {
      transport: head.transport,
      agent: head.agent,
      nativeId: fork.sessionId,
      ...(fork.resumeCursor ? { resumeCursor: fork.resumeCursor } : {})
    },
    origin: 'forked',
    mintedAtFence: fence,
    observedAt: Date.now(),
    forkedFromKey: agentSessionProviderHandleKey(head)
  })
}

export function commitAgentSessionRewindCompletion(
  draft: AgentSessionStoreState,
  sessionId: string,
  fence: number,
  rewind: AgentSessionRewindRecord,
  cursor: AgentJournalCursor,
  cancel?: UsageLimitContinueIdentity,
  childBoundary?: NonNullable<AgentSessionRecord['forkedFrom']>['childBoundary']
): void {
  const record = draft.records.get(sessionId)
  if (
    !record ||
    record.lease.runtimeFence !== fence ||
    record.rewind?.operationId !== rewind.operationId ||
    (rewind.contextClearOperationId !== undefined &&
      record.providerContextBoundary?.operationId !== rewind.contextClearOperationId)
  ) {
    throw new Error('agent_session_rewind:stale-context')
  }
  const {
    retained: _retained,
    hydrationVerified: _hydrationVerified,
    providerRevert: _providerRevert,
    ...current
  } = rewind
  if (current.providerFork) {
    const { coverage: _coverage, ...fork } = current.providerFork
    current.providerFork = fork
  }
  const filesRestored = rewind.filesRestored ?? (rewind.restoreFiles === true ? false : undefined)
  const base = cancel ? cancelAgentSessionUsageLimitContinue(record, cancel) : record
  draft.records.set(sessionId, {
    // Keep instructions and divider receipts for journal-only cuts since the provider context never moved.
    ...(rewind.journalOnly ? base : withoutAgentSessionInstructionsKey(base)),
    // The rewound transcript decides its dividers; a repair must not re-add one it cut.
    ...(rewind.journalOnly
      ? {}
      : { providerSwitchDivider: undefined, stagedTargetSelection: undefined }),
    ...(childBoundary && record.forkedFrom
      ? { forkedFrom: { ...record.forkedFrom, childBoundary } }
      : {}),
    // A fresh session as after /clear: no handle reopens the old one; the kept history replaces any owed handoff.
    ...(rewind.portable
      ? {
          providerHandoff: undefined,
          providerContextBoundary: {
            operationId: portableRewindContextId(rewind.operationId),
            afterFence: fence,
            clearedAt: Date.now()
          }
        }
      : {}),
    providerHandleChain: rewind.portable ? [] : rewindProviderChain(record, rewind, fence),
    rewind: {
      ...current,
      ...(filesRestored !== undefined ? { filesRestored } : {}),
      phase: 'completed',
      epoch: cursor.epoch,
      ...(rewind.contextClearOperationId ? { sequence: cursor.sequence } : {})
    }
  })
  settleAgentSessionOperationInto(draft, {
    callerKey: rewind.callerKey,
    operationId: rewind.operationId,
    outcome: {
      status: 'succeeded',
      sessionId,
      rewind: {
        itemId: rewind.itemId,
        epoch: cursor.epoch,
        ...(rewind.contextClearOperationId ? { sequence: cursor.sequence } : {}),
        ...(filesRestored !== undefined ? { filesRestored } : {}),
        ...(rewind.filesKeptOfUnknownAge ? { filesKeptOfUnknownAge: true } : {}),
        ...(rewind.filesRollbackIncomplete ? { filesRollbackIncomplete: true } : {}),
        ...(rewind.filesPartlyRestored ? { filesPartlyRestored: rewind.filesPartlyRestored } : {})
      }
    }
  })
}
