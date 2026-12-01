import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import {
  isCodexAppServerRequestError,
  isCodexMethodRefusal
} from '../../app-server/codex-app-server-request-error'
import type { CodexAppServerRpc } from '../../app-server/codex-app-server-session'

export function createCodexTurnAcknowledgement(sessions: ReadonlyMap<string, CodexSession>) {
  return async (record: AgentSessionRecord, observedTurnId: string): Promise<void> => {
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
      return
    }
    await acknowledgeViewedCodexTurn(
      (method, params) => live.connection.request(method, params, { timeoutMs: 3000 }),
      threadId,
      observedTurnId,
      () =>
        sessions.get(record.sessionId) === live &&
        live.threadId === threadId &&
        !live.ended &&
        !live.connection.closed
    )
  }
}

async function acknowledgeViewedCodexTurn(
  request: CodexAppServerRpc['request'],
  threadId: string,
  observedTurnId: string,
  stillOwnsView: () => boolean
): Promise<void> {
  const response = readRecord(await request('thread/read', { threadId, includeTurns: false }))
  const receipt = readRecord(response.readState)
  const revision = readString(receipt, 'revision')
  // Viewing a delivered reply does not override a manual unread set in Codex.
  if (
    readRecord(response.thread).id !== threadId ||
    !revision ||
    readRecord(receipt.firstUnread).type !== 'turn'
  ) {
    return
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
    return
  }

  try {
    await request('thread/readState/update', {
      threadId,
      expectedRevision: revision,
      operation: { type: 'read' }
    })
  } catch (error) {
    if (
      isCodexMethodRefusal(error) ||
      (isCodexAppServerRequestError(error) && readRecord(error.data).reason === 'readStateConflict')
    ) {
      return
    }
    throw error
  }
}
