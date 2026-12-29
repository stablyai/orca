import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import {
  closedThreadDoneAt,
  threadKey,
  type ThreadIdentity,
  type ThreadRecord
} from '#shared/threads/thread-record'
import type { ClosedThread } from '#shared/threads/thread-wire'
import type { ThreadSnoozeState } from '../push/notifications/thread-notification-snoozes'
import { returnFields } from './open-thread-states'

export function canReopen({ chat, provider, agent }: ThreadIdentity): boolean {
  return Boolean(chat || (provider && isAiVaultAgent(agent)))
}

/** Bots' chats and archived workspaces keep their threads to themselves. */
export function listsThreads(summary: RuntimeWorktreePsSummary | undefined): boolean {
  return (
    !!summary &&
    !summary.isArchived &&
    !summary.bot &&
    !summary.botHome &&
    (!summary.botOwner || summary.botOwner.released === true)
  )
}

export function closedThreads(
  records: readonly ThreadRecord[],
  {
    summaryOf,
    isOpen,
    titleOf,
    snoozeOf,
    now
  }: {
    summaryOf: (workspace: string) => RuntimeWorktreePsSummary | undefined
    isOpen: (record: ThreadRecord) => boolean
    titleOf: (record: ThreadRecord) => string
    snoozeOf: (record: ThreadRecord) => ThreadSnoozeState
    now: number
  }
): ClosedThread[] {
  return records
    .flatMap((record): ClosedThread[] => {
      const { choice, closed, workspace, chat, provider, agent } = record
      const summary = closed && summaryOf(workspace)
      if (!summary || !listsThreads(summary) || !canReopen(record) || isOpen(record)) {
        return []
      }
      const snooze = snoozeOf(record)
      const {
        state,
        returnedAt = 0,
        ...back
      } = returnFields(snooze, choice, Math.max(closed.at, closed.turn ?? 0), now)
      const doneAt = state ? undefined : closedThreadDoneAt(record, now, returnedAt)
      return [
        {
          id: threadKey(record),
          ...back,
          state: state ?? (doneAt === undefined ? 'closed' : 'done'),
          ...(doneAt === undefined ? (returnedAt ? { returnedAt } : {}) : { doneAt }),
          worktreeId: summary.worktreeId,
          workspaceName: summary.displayName,
          ...(summary.repo ? { projectName: summary.repo } : {}),
          agent,
          ...(chat ? { chatSessionId: chat } : { providerSessionId: provider }),
          title: titleOf(record),
          at: closed.at,
          ...(summary.linkedPR
            ? { pullRequest: { number: summary.linkedPR.number, state: summary.linkedPR.state } }
            : {})
        }
      ]
    })
    .sort((a, b) => b.at - a.at)
}
