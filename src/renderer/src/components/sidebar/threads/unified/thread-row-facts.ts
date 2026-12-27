import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { threadAgentStateLabel } from '../../../activity/threads/activity-thread-presentation'
import type { SidebarThread } from '../thread-record'
import { threadListTitle } from './thread-list-title'
import { threadMark, threadStarted, type ThreadMark } from './thread-mark'
import { threadMarkWords } from './thread-mark-words'
import { useChatHitUsageLimit } from './use-chat-usage-limit'
import { useThreadHostName } from './use-thread-host-name'

function threadStatus(
  thread: SidebarThread,
  archived: boolean,
  mark: ThreadMark | undefined,
  t: Translate
): string {
  if (archived) {
    return t('threads.archived', 'Archived')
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

/** A working thread's age is its turn's. */
function threadSince(thread: SidebarThread, mark: ThreadMark | undefined): number {
  const entry = thread.currentAgentEntry
  return mark === 'working' && entry
    ? (entry.turnStartedAt ?? entry.stateStartedAt)
    : thread.latestTimestamp
}

/** What a thread's row says, however it is laid out. */
export function useThreadRowFacts(
  thread: SidebarThread,
  archived: boolean,
  namesHomeHosts: boolean
) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { worktree, repo } = thread
  const workspace = isThreadHomeWorktree(worktree)
    ? t('startPage.noProject', 'No project')
    : worktree.displayName?.trim() || worktree.branch?.trim()
  const host = useThreadHostName(worktree, repo, namesHomeHosts)
  const ownMark = archived ? undefined : threadMark(thread)
  const chatHitLimit = useChatHitUsageLimit(thread, ownMark === 'failed')
  const mark: ThreadMark | undefined = chatHitLimit ? 'limited' : ownMark
  const since = threadSince(thread, mark)
  const age = useNowSnapshot(30_000, (now) => formatUiShortTimeAgo(since, locale, now))
  const title =
    threadListTitle(thread.paneTitle, t) || workspace || t('threads.newChat', 'New chat')
  const agent = thread.plainTerminal
    ? t('threads.terminal', 'Terminal')
    : formatAgentTypeLabel(thread.agentType)
  const status = threadStatus(thread, archived, mark, t)
  // A folder's own workspace goes by the project's name.
  const fullPlace = [...new Set([repo?.displayName, workspace, host])].filter(Boolean).join(' · ')
  return {
    title,
    workspace,
    host,
    mark,
    label: [title, agent, fullPlace, status].filter(Boolean).join(', '),
    tooltip: [title, fullPlace, `${status} · ${age}`].filter(Boolean).join('\n')
  }
}
