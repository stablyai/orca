import {
  providerDiagnostic,
  type SubmissionRejectionFact
} from '#shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureWords,
  type AgentJournalDispatchRejection
} from '#shared/agent-session/failures/agent-session-failure-words'

import type { CodexTurnEnd } from './codex-structured-dispatch-echo'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { readCodexJournalRecord } from '../journal/codex-structured-journal-translation-values'
import {
  readCodexThreadId,
  readCodexErrorMessage,
  readCodexTurnId,
  readCodexTurnStatus
} from '../../app-server/codex-structured-thread-facts'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { codexAccessFailure } from '../session-lifecycle/codex-authentication-failure'
import { noteCodexSessionTurnSucceeded } from '../launch/codex-auth-retirement'
// Turn ends release execution holds; only a user-message receipt confirms delivery.

export function codexDispatchRejection(
  failure: SubmissionRejectionFact,
  account?: CodexSession['account']
): AgentJournalDispatchRejection {
  return agentSessionFailureWords(
    { ...failure, ...(account ? { account } : {}) },
    {
      surface: 'rejection',
      agentName: TUI_AGENT_DISPLAY_NAMES.codex,
      provider: 'codex'
    }
  )
}

function failedTurn(error: unknown): CodexTurnEnd {
  const access = codexAccessFailure({ error })
  if (access?.kind === 'notSignedIn') {
    return { status: 'failed', notSignedIn: true, detail: access.detail }
  }
  const message = readCodexErrorMessage({ error })
  return { status: 'failed', ...(message ? { detail: providerDiagnostic(message, 'person') } : {}) }
}

/** Pre-0.148 unopened turns can end with only a final error; opened turns still send turn/completed. */
function unopenedTurnFailure(
  session: Pick<CodexSession, 'threadId' | 'dispatchEchoes'>,
  method: string,
  params: unknown,
  turnId: string
): CodexTurnEnd | null {
  if (
    method !== 'error' ||
    readCodexJournalRecord(params).willRetry !== false ||
    session.dispatchEchoes.hasOpened(session.threadId, turnId)
  ) {
    return null
  }
  return failedTurn(readCodexJournalRecord(params).error)
}

export function readCodexTurnEnd(method: string, params: unknown): CodexTurnEnd | null {
  if (method !== 'turn/completed') {
    return null
  }
  const status = readCodexTurnStatus(params)
  if (status === 'interrupted') {
    return { status: 'interrupted' }
  }
  if (status === 'failed') {
    return failedTurn(readCodexJournalRecord(readCodexJournalRecord(params).turn).error)
  }
  return { status: 'completed' }
}

/** Records a turn Codex opened, ahead of the frames that may report the thread idle before it ends. */
export function noteCodexTurnOpened(
  session: Pick<CodexSession, 'threadId' | 'dispatchEchoes'>,
  method: string,
  params: unknown
): void {
  const turnId = method === 'turn/started' ? readCodexTurnId(params) : null
  if (turnId && (readCodexThreadId(params) ?? session.threadId) === session.threadId) {
    session.dispatchEchoes.opened(session.threadId, turnId)
  }
}

export function publishCodexTurnOpened(
  session: CodexSession,
  frame: { sessionId: string; method: string; params: unknown },
  sessions: ReadonlyMap<string, CodexSession>
): void {
  const { method, params } = frame
  const turnId = method === 'turn/started' ? readCodexTurnId(params) : null
  if (!turnId || (readCodexThreadId(params) ?? session.threadId) !== session.threadId) {
    return
  }
  const publish = (): void => {
    if (!session.ended && sessions.get(frame.sessionId) === session) {
      session.dispatchEchoes.published(session.threadId, turnId)
    }
  }
  const written = session.events?.written?.()
  if (written) {
    void written.then(
      (result) => {
        if (result.ok) {
          publish()
        }
      },
      () => {}
    )
  } else {
    publish()
  }
}

export function settleCodexSendsInEndedTurn(
  session: Pick<
    CodexSession,
    'threadId' | 'dispatchEchoes' | 'account' | 'codexHome' | 'ended' | 'connection' | 'auth'
  >,
  frame: { sessionId: string; method: string; params: unknown }
): void {
  const turnId = readCodexTurnId(frame.params)
  const end = turnId
    ? (readCodexTurnEnd(frame.method, frame.params) ??
      unopenedTurnFailure(session, frame.method, frame.params, turnId))
    : null
  if (
    !turnId ||
    !end ||
    (readCodexThreadId(frame.params) ?? session.threadId) !== session.threadId
  ) {
    return
  }
  if (end.status === 'completed') {
    noteCodexSessionTurnSucceeded(session)
  }
  session.dispatchEchoes.endTurn(session.threadId, turnId, end)
}
