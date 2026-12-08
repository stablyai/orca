import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ProviderReadOutcome } from '../../../../shared/agent-session/view/agent-session-attention'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import {
  isCodexAppServerRequestError,
  isCodexMethodRefusal
} from '../../app-server/codex-app-server-request-error'
import type { CodexAppServerRpc } from '../../app-server/codex-app-server-session'

type ReadSession = Pick<CodexSession, 'threadId' | 'fence' | 'ended'> & {
  connection: Pick<CodexSession['connection'], 'closed' | 'request'>
}

export function createCodexTurnAcknowledgement(sessions: ReadonlyMap<string, ReadSession>) {
  return async (
    record: AgentSessionRecord,
    observedTurnId: string
  ): Promise<ProviderReadOutcome> => {
    const threadId = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
      .nativeId
    const live = sessions.get(record.sessionId)
    if (
      !threadId ||
      !live ||
      live.fence !== record.lease.runtimeFence ||
      live.threadId !== threadId ||
      live.ended ||
      live.connection.closed
    ) {
      return 'retry'
    }
    try {
      return await acknowledgeViewedCodexTurn(
        (method, params) => live.connection.request(method, params, { timeoutMs: 3000 }),
        threadId,
        observedTurnId,
        () =>
          sessions.get(record.sessionId) === live &&
          live.threadId === threadId &&
          !live.ended &&
          !live.connection.closed
      )
    } catch (error) {
      if (isCodexMethodRefusal(error)) {
        return 'skipped'
      }
      if (
        isCodexAppServerRequestError(error) &&
        readRecord(error.data).reason === 'readStateConflict'
      ) {
        return 'retry'
      }
      throw error
    }
  }
}

async function acknowledgeViewedCodexTurn(
  request: CodexAppServerRpc['request'],
  threadId: string,
  observedTurnId: string,
  stillOwnsView: () => boolean
): Promise<ProviderReadOutcome> {
  const response = readRecord(await request('thread/read', { threadId, includeTurns: false }))
  const receipt = readRecord(response.readState)
  const revision = readString(receipt, 'revision')
  if (readRecord(response.thread).id !== threadId || response.readState === null) {
    return 'retry'
  }
  // Older providers omit the receipt. A threadStart marker is an explicit manual unread.
  if (
    !revision ||
    (receipt.firstUnread !== null && readRecord(receipt.firstUnread).type !== 'turn')
  ) {
    return 'skipped'
  }

  // Codex flushes the terminal turn before advancing the revision. Sample the history
  // after the receipt so an unseen result either changes the last turn or defeats the CAS.
  const page = readRecord(
    await request('thread/turns/list', {
      threadId,
      limit: 1,
      sortDirection: 'desc',
      itemsView: 'summary'
    })
  )
  const turn = readRecord(Array.isArray(page.data) ? page.data[0] : undefined)
  if (
    turn.id !== observedTurnId ||
    (turn.status !== 'completed' && turn.status !== 'interrupted' && turn.status !== 'failed') ||
    !stillOwnsView()
  ) {
    return 'retry'
  }
  if (receipt.firstUnread === null) {
    return 'accepted'
  }
  const updated = readRecord(
    await request('thread/readState/update', {
      threadId,
      expectedRevision: revision,
      operation: { type: 'read' }
    })
  )
  return readRecord(updated.readState).firstUnread === null ? 'accepted' : 'retry'
}
