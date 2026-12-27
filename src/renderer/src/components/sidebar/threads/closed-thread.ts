import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'
import type { SavedThread, SidebarThread } from './thread-record'

const closedRows = new WeakMap<SavedThread, SidebarThread>()

export function closedThread(
  saved: SavedThread,
  worktree: Worktree,
  store: Pick<ActivityThreadSnapshot['storeData'], 'repos'>
): SidebarThread {
  const repo = findIndexedRepoOwnerForHost(store.repos, worktree.repoId, saved.host)
  const cached = closedRows.get(saved)
  if (cached && cached.worktree === worktree && cached.repo === repo) {
    return cached
  }
  const id = `history:${saved.key}`
  const thread: SidebarThread = {
    saved,
    paneKey: id,
    worktree,
    repo,
    paneTitle: saved.title,
    agentType: saved.agent,
    latestTimestamp: saved.at,
    tab: {
      id,
      worktreeId: saved.workspace,
      createdAt: saved.at,
      ptyId: null,
      title: saved.title,
      customTitle: null,
      color: null,
      sortOrder: 0
    },
    unread: false,
    events: [],
    latestEvent: null,
    currentAgentEntry: null,
    currentAgentState: null,
    responsePreview: ''
  }
  closedRows.set(saved, thread)
  return thread
}
