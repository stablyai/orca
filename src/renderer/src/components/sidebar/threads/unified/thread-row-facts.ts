import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { agentSessionShownName } from '#shared/agent-session/conversation-naming/agent-session-fork-name'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { getRepoDisplayLabel } from '#shared/repository/appearance/repo-display-labels'
import { threadAgentStateLabel } from '../../../activity/threads/activity-thread-presentation'
import { sidebarWorkspaceName } from '../../workspace-card/identity/worktree-card-title-display'
import { useAgentElsewhereLabel } from '../../use-agent-elsewhere-label'
import type { SidebarThread } from '../thread-record'
import { threadRowTitle } from './thread-list-title'
import { threadMark, threadStarted, type ThreadMark } from './thread-mark'
import { threadMarkWords } from './thread-mark-words'
import { useChatHitUsageLimit } from './use-chat-usage-limit'
import type { useThreadChatNaming } from './use-thread-chat-naming'
import { useThreadHostName } from './use-thread-host-name'

type ThreadSnoozeState = 'snoozed' | 'woke' | undefined

/** Being back from a snooze is news, but whatever asks for the user or still runs says more. */
const yieldsToWoke = (mark: ThreadMark | undefined): boolean =>
  !mark || mark === 'unread' || mark === 'done'

function threadStatus(
  thread: SidebarThread,
  archived: boolean,
  snooze: ThreadSnoozeState,
  mark: ThreadMark | undefined,
  t: Translate
): string {
  if (archived) {
    return t('threads.done', 'Done')
  }
  if (snooze === 'snoozed') {
    return t('threads.snooze.section', 'Snoozed')
  }
  if (mark === 'woke') {
    return t('threads.snooze.wokeFrom', 'Woke from snooze')
  }
  if (thread.saved) {
    return t('threads.closed', 'Closed')
  }
  const words = mark && threadMarkWords(mark, t)?.[0]
  if (words) {
    return words
  }
  return threadStarted(thread) ? threadAgentStateLabel(thread, t) : t('threads.open', 'Open')
}

/** A closed thread keeps the title it had, so an older fork's can still end in the " fork" its mark replaces. */
function closedForkTitle(title: string, sessionId: string, name: string | null): string {
  return (
    agentSessionShownName(
      { conversationName: title, forkedFrom: { sessionId } },
      name ?? undefined
    ) ?? title
  )
}

/** What a thread's row says, however it is laid out. */
export function useThreadRowFacts(
  thread: SidebarThread,
  archived: boolean,
  namesHomeHosts: boolean,
  snooze?: ThreadSnoozeState,
  chatNaming?: ReturnType<typeof useThreadChatNaming>
) {
  const t = useTranslate()
  const { worktree, repo } = thread
  const repos = useAppStoreKey('repos')
  const project = repo ? getRepoDisplayLabel(repo, repos) : undefined
  const executionHostId = getWorktreeExecutionHostId(worktree, repo ?? undefined)
  const { revision, statuses } = useHostAgentCatalogRevision(
    executionHostId,
    thread.plainTerminal ? null : thread.agentType
  )
  const workspace = isThreadHomeWorktree(worktree)
    ? t('startPage.noProject', 'No project')
    : sidebarWorkspaceName(worktree, t).trim() || worktree.branch?.trim()
  const elsewhere = useAgentElsewhereLabel(
    archived || thread.saved ? null : (thread.currentAgentEntry ?? thread.paneEntry),
    worktree.id,
    worktree.hostId
  )
  const host = useThreadHostName(worktree, repo, namesHomeHosts)
  const ownMark = archived || snooze === 'snoozed' ? undefined : threadMark(thread)
  const chatHitLimit = useChatHitUsageLimit(thread, ownMark === 'failed')
  const mark: ThreadMark | undefined = chatHitLimit
    ? 'limited'
    : snooze === 'woke' && yieldsToWoke(ownMark)
      ? 'woke'
      : ownMark
  const rowTitle = threadRowTitle(thread, workspace, t)
  const forkSourceId = chatNaming?.forkSourceId ?? null
  const forked = forkSourceId !== null
  const title =
    forked && thread.saved
      ? closedForkTitle(rowTitle, forkSourceId, chatNaming?.name ?? null)
      : rowTitle
  const spokenTitle = forked
    ? t('components.native-chat.fork.accessibleName', 'Fork: {{name}}', {
        name: title,
        interpolation: { escapeValue: false }
      })
    : title
  const agent = thread.plainTerminal
    ? t('threads.terminal', 'Terminal')
    : recomputeOn([revision, statuses], () =>
        thread.agentType
          ? getAgentLabel(thread.agentType, executionHostId, statuses)
          : formatAgentTypeLabel(thread.agentType)
      )
  const status = threadStatus(thread, archived, snooze, mark, t)
  const statusLabel =
    !archived && snooze !== 'snoozed' && thread.unread
      ? t('workspace.activity.unreadLabel', '{{status}} · Unread', { status })
      : status
  // A folder's own workspace goes by the project's name.
  const fullPlace = [
    ...new Set([project, workspace === repo?.displayName ? undefined : workspace, elsewhere, host])
  ]
    .filter(Boolean)
    .join(' · ')
  return {
    title,
    spokenTitle,
    forked,
    project,
    workspace,
    elsewhere,
    host,
    mark,
    agent,
    status,
    label: [spokenTitle, agent, fullPlace, statusLabel].filter(Boolean).join(', ')
  }
}
