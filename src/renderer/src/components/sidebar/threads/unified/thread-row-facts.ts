import { useTranslate, type Translate } from '@/i18n/use-translate'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { threadAgentStateLabel } from '../../../activity/threads/activity-thread-presentation'
import { sidebarWorkspaceName } from '../../workspace-card/identity/worktree-card-title-display'
import type { SidebarThread } from '../thread-record'
import { threadRowTitle } from './thread-list-title'
import { threadMark, threadStarted, type ThreadMark } from './thread-mark'
import { threadMarkWords } from './thread-mark-words'
import { useThreadWhileMoving } from './use-thread-while-moving'
import { useChatHitUsageLimit } from './use-chat-usage-limit'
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

/** What a thread's row says, however it is laid out. */
export function useThreadRowFacts(
  current: SidebarThread,
  archived: boolean,
  namesHomeHosts: boolean,
  snooze?: ThreadSnoozeState
) {
  const t = useTranslate()
  const thread = useThreadWhileMoving(current)
  const { worktree, repo } = thread
  const workspace = isThreadHomeWorktree(worktree)
    ? t('startPage.noProject', 'No project')
    : sidebarWorkspaceName(worktree, t).trim() || worktree.branch?.trim()
  const host = useThreadHostName(worktree, repo, namesHomeHosts)
  const ownMark = archived || snooze === 'snoozed' ? undefined : threadMark(thread)
  const chatHitLimit = useChatHitUsageLimit(thread, ownMark === 'failed')
  const mark: ThreadMark | undefined = chatHitLimit
    ? 'limited'
    : snooze === 'woke' && yieldsToWoke(ownMark)
      ? 'woke'
      : ownMark
  const title = threadRowTitle(thread, workspace, t)
  const agent = thread.plainTerminal
    ? t('threads.terminal', 'Terminal')
    : formatAgentTypeLabel(thread.agentType)
  const status = threadStatus(thread, archived, snooze, mark, t)
  const statusLabel =
    !archived && snooze !== 'snoozed' && thread.unread
      ? t('workspace.activity.unreadLabel', '{{status}} · Unread', { status })
      : status
  // A folder's own workspace goes by the project's name.
  const fullPlace = [...new Set([repo?.displayName, workspace, host])].filter(Boolean).join(' · ')
  return {
    title,
    workspace,
    host,
    mark,
    agent,
    status,
    label: [title, agent, fullPlace, statusLabel].filter(Boolean).join(', ')
  }
}
