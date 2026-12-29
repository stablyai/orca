import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { closedThreadDoneAt, threadKey, type ThreadRecord } from '#shared/threads/thread-record'
import type { ClosedThread } from '#shared/threads/thread-wire'

function canReopen({ chat, provider, agent }: ThreadRecord): boolean {
  return Boolean(chat || (provider && isAiVaultAgent(agent)))
}

/** Bots' chats and archived workspaces keep their threads to themselves. */
function listsThreads(summary: RuntimeWorktreePsSummary | undefined): boolean {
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
    now
  }: {
    summaryOf: (workspace: string) => RuntimeWorktreePsSummary | undefined
    isOpen: (record: ThreadRecord) => boolean
    titleOf: (record: ThreadRecord) => string
    now: number
  }
): ClosedThread[] {
  return records
    .flatMap((record): ClosedThread[] => {
      const { closed, workspace, chat, provider, agent } = record
      const summary = closed && summaryOf(workspace)
      if (!summary || !listsThreads(summary) || !canReopen(record) || isOpen(record)) {
        return []
      }
      const doneAt = closedThreadDoneAt(record, now)
      return [
        {
          id: threadKey(record),
          state: doneAt === undefined ? 'closed' : 'done',
          ...(doneAt === undefined ? {} : { doneAt }),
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
