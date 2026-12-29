import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import {
  closedThreadDoneAt,
  threadKey,
  type ThreadIdentity,
  type ThreadRecord
} from '#shared/threads/thread-record'
import type { ClosedThread } from '#shared/threads/thread-wire'
import { returnFields } from './open-thread-states'
import type { ThreadRecordStore } from './thread-record-store'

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
  store: ThreadRecordStore,
  {
    summaryOf,
    isOpen,
    titleOf,
    now
  }: {
    summaryOf: (workspace: string) => RuntimeWorktreePsSummary | undefined
    isOpen: (record: ThreadRecord) => boolean
    titleOf: (record: ThreadRecord) => string
    now: number
  }
): ClosedThread[] {
  return Object.values(store.records())
    .flatMap((record): ClosedThread[] => {
      const { choice, closed, workspace, chat, provider, agent } = record
      const summary = closed && summaryOf(workspace)
      if (!summary || !listsThreads(summary) || !canReopen(record) || isOpen(record)) {
        return []
      }
      const snooze = store.snoozeState(record, undefined, now)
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
          worktreeId: workspace,
          workspaceName: summary.displayName,
          ...(summary.repo ? { projectName: summary.repo } : {}),
          agent,
          ...(chat ? { chatSessionId: chat } : { providerSessionId: provider }),
          title: titleOf(record),
          at: closed.at
        }
      ]
    })
    .sort((a, b) => b.at - a.at)
}
