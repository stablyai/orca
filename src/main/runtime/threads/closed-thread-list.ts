import { chatPaneAddressTabId } from '#shared/agent-session/view/chat-pane-address'
import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  closedThreadDoneAt,
  threadKey,
  type ThreadIdentity,
  type ThreadRecord
} from '#shared/threads/thread-record'
import type { ClosedThread } from '#shared/threads/thread-wire'
import type { ThreadSnoozeState } from '../push/notifications/thread-notification-snoozes'
import { returnFields } from './open-thread-states'

/** At least as loose as any host compares paths; the summary lookup decides. */
export const loosePath = (workspace: string): string =>
  workspace
    .normalize('NFC')
    .replaceAll('\\', '/')
    .toLowerCase()
    .replace('//wsl$/', '//wsl.localhost/')
    .replace('::/private/', '::/')
    .replace(/\/+$/, '')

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
    paneOf,
    snoozeOf,
    now,
    doneAfterMs
  }: {
    summaryOf: (workspace: string) => RuntimeWorktreePsSummary | undefined
    isOpen: (record: ThreadRecord) => boolean
    titleOf: (record: ThreadRecord) => string
    /** The pane of a tab that is still there and would resume it. */
    paneOf: (record: ThreadRecord) => string | undefined
    snoozeOf: (record: ThreadRecord) => ThreadSnoozeState
    now: number
    doneAfterMs: number
  }
): ClosedThread[] {
  return records
    .flatMap((record): ClosedThread[] => {
      const { choice, last, workspace, chat, provider, agent } = record
      const summary = last && summaryOf(workspace)
      if (!summary || !listsThreads(summary) || !canReopen(record) || isOpen(record)) {
        return []
      }
      const snooze = snoozeOf(record)
      const leaf = parsePaneKey(paneOf(record) ?? '')
      const {
        state,
        returnedAt = 0,
        ...back
      } = returnFields(snooze, choice, Math.max(last.at, last.turn ?? 0), now)
      const doneAt = state ? undefined : closedThreadDoneAt(record, now, returnedAt, doneAfterMs)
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
          ...(leaf ? { tabId: `${leaf.tabId}::${leaf.leafId}` } : {}),
          title: titleOf(record),
          at: last.at,
          ...(summary.linkedPR
            ? { pullRequest: { number: summary.linkedPR.number, state: summary.linkedPR.state } }
            : {})
        }
      ]
    })
    .sort((a, b) => b.at - a.at)
}

type RowNamer = (row: {
  paneKey: string
  tabId: string
  worktreeId: string
  agentType: string
}) => string | null | undefined

/** A chat can be renamed after it closed. */
export function closedThreadTitles(nameOf: RowNamer): (record: ThreadRecord) => string {
  return ({ chat, workspace, agent, pane, last }) =>
    (chat &&
      nameOf({
        paneKey: pane,
        tabId: chatPaneAddressTabId(chat),
        worktreeId: workspace,
        agentType: agent
      })) ||
    (last?.title ?? '')
}
