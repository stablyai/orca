/** Chat approvals Orca reported open. Each closes as soon as its journal item settles: answered in
 *  the worker's own chat, or gone. Orca's own answers write their closing lines themselves, except
 *  one a restart cut off. */
import type { JournalPublication } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-conversations'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { subscribeForRedrive } from '../../mailbox/structured-pointer/structured-session-journal-redrive'
import { structuredMailboxCustody } from '../../mailbox/routing/structured-session-mail-target'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import {
  answeredByOrca,
  chatApprovalCloseOutcome,
  interruptedOrcaAnswerOutcome,
  readChatWorkerPrompt,
  type ChatWorkerPromptReader
} from './chat-worker-approval-prompt'
import {
  TERMINAL_APPROVAL_ID_PREFIX,
  approvalReportId,
  closeReportedApproval,
  recentOpenApprovalReports
} from './worker-approval-report'
import { workerApprovalDecisionOf } from './worker-approval'

export type ChatJournalWatch = (
  sessionId: string,
  onChange: () => void,
  relevant: (publication: JournalPublication) => boolean
) => () => void

const watchHostJournal: ChatJournalWatch = (sessionId, onChange, relevant) => {
  const host = getStructuredAgentSessionHost()
  return host ? subscribeForRedrive(host, sessionId, onChange, relevant) : () => {}
}

type WatchedSession = {
  approvals: Map<string, Set<string>>
  /** Approvals whose last check could not read them or store their close. */
  unchecked: Set<string>
  stop: () => void
}

export class ChatWorkerApprovalWatch {
  private readonly sessions = new Map<string, WatchedSession>()

  constructor(
    private readonly deps: Pick<WorkerTurnStopReportDeps, 'getDb' | 'notify'> & {
      readPrompt?: ChatWorkerPromptReader
      watchJournal?: ChatJournalWatch
      signal: AbortSignal
    }
  ) {
    deps.signal.addEventListener(
      'abort',
      () => {
        for (const session of this.sessions.values()) {
          session.stop()
        }
        this.sessions.clear()
      },
      { once: true }
    )
  }

  track(sessionId: string, approvalId: string, dispatchId: string): void {
    if (this.deps.signal.aborted) {
      return
    }
    let session = this.sessions.get(sessionId)
    if (!session) {
      const approvals = new Map<string, Set<string>>()
      const watch = this.deps.watchJournal ?? watchHostJournal
      session = {
        approvals,
        unchecked: new Set(),
        stop: watch(
          sessionId,
          () => void this.check(sessionId),
          (publication) =>
            !publication.commit ||
            publication.commit.items.some((item) => approvals.has(item.itemId))
        )
      }
      if (this.deps.signal.aborted) {
        session.stop()
        return
      }
      this.sessions.set(sessionId, session)
    }
    const dispatchIds = session.approvals.get(approvalId) ?? new Set<string>()
    dispatchIds.add(dispatchId)
    session.approvals.set(approvalId, dispatchIds)
  }

  /** `only` limits the read to one approval and any whose last check failed, so a burst is not re-read for each. */
  async check(sessionId: string, only?: string): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (!session || this.deps.signal.aborted) {
      return
    }
    for (const [approvalId, dispatchIds] of session.approvals) {
      if (only !== undefined && approvalId !== only && !session.unchecked.has(approvalId)) {
        continue
      }
      // An unreadable chat proves nothing: keep watching.
      const prompt = await (this.deps.readPrompt ?? readChatWorkerPrompt)(
        sessionId,
        approvalId
      ).catch(() => undefined)
      if (this.deps.signal.aborted) {
        return
      }
      if (prompt?.body.resolution.state === 'pending') {
        session.unchecked.delete(approvalId)
        continue
      }
      session.unchecked.add(approvalId)
      if (prompt === undefined) {
        continue
      }
      const appStartedAt = Date.now() - process.uptime() * 1000
      const outcome =
        chatApprovalCloseOutcome(prompt) ?? interruptedOrcaAnswerOutcome(prompt, appStartedAt)
      const db = this.deps.getDb()
      if (outcome && !db) {
        // Keep it: the next journal change retries once the database is back.
        continue
      }
      if (outcome && db) {
        for (const dispatchId of dispatchIds) {
          if (this.deps.signal.aborted) {
            return
          }
          const dispatch = db.dispatches.getDispatchContextById(dispatchId)
          if (!dispatch || closeReportedApproval(db, dispatch, approvalId, outcome, this.deps)) {
            dispatchIds.delete(dispatchId)
          }
        }
      }
      if (!outcome || dispatchIds.size === 0) {
        session.approvals.delete(approvalId)
        session.unchecked.delete(approvalId)
      }
    }
    if (session.approvals.size === 0 && this.sessions.get(sessionId) === session) {
      session.stop()
      this.sessions.delete(sessionId)
    }
  }

  /** After a restart, picks up approvals reported open whose closing line never came. */
  async adopt(): Promise<void> {
    if (this.deps.signal.aborted) {
      return
    }
    const db = this.deps.getDb()
    const sessions = new Set<string>()
    for (const { approval, dispatch } of db ? recentOpenApprovalReports(db) : []) {
      if (this.deps.signal.aborted) {
        return
      }
      const { approvalId } = approval
      if (
        !db ||
        approvalId.startsWith(TERMINAL_APPROVAL_ID_PREFIX) ||
        db.inbox.getMessageById(approvalReportId(dispatch.id, approvalId, 'closed'))
      ) {
        continue
      }
      // The chat's live session, its `/clear` successor included; null once the Dispatch ended.
      const custody = structuredMailboxCustody(`dispatch:${dispatch.id}`, db)
      if (custody === 'unverifiable') {
        continue
      }
      const sessionId = typeof custody === 'object' ? custody.sessionId : null
      if (!sessionId) {
        // The worker is gone, so nothing can answer it now.
        closeReportedApproval(
          db,
          dispatch,
          approvalId,
          { by: 'unknown', decision: null, reason: null, reasonDelivered: false },
          this.deps
        )
        continue
      }
      const prompt = await (this.deps.readPrompt ?? readChatWorkerPrompt)(
        sessionId,
        approvalId
      ).catch(() => undefined)
      if (this.deps.signal.aborted) {
        return
      }
      if (prompt && answeredByOrca(prompt)) {
        // Orca stopped after answering it but before storing that answer's closing line.
        closeReportedApproval(
          db,
          dispatch,
          approvalId,
          {
            by: 'unknown',
            decision: workerApprovalDecisionOf(prompt.body),
            reason: null,
            reasonDelivered: false
          },
          this.deps
        )
        continue
      }
      this.track(sessionId, approvalId, dispatch.id)
      sessions.add(sessionId)
    }
    await Promise.all([...sessions].map((sessionId) => this.check(sessionId)))
  }
}
