import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import {
  closedThreadDoneAt,
  threadKey,
  type ThreadIdentity,
  type ThreadRecord
} from '#shared/threads/thread-record'
import type { ClosedThread } from '#shared/threads/thread-wire'
import { snoozeOrWake } from './open-thread-states'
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
      const { closed, workspace, chat, provider, agent, pane } = record
      const summary = closed && summaryOf(workspace)
      if (!summary || !listsThreads(summary) || !canReopen(record) || isOpen(record)) {
        return []
      }
      const snooze = snoozeOrWake(store, pane, undefined, now)
      const doneAt = snooze ? undefined : closedThreadDoneAt(record, now)
      return [
        {
          id: threadKey(record),
          state: doneAt === undefined ? 'closed' : 'done',
          ...snooze,
          ...(doneAt === undefined ? {} : { doneAt }),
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
