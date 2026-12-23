import type { TaskStream } from '../../task-list/task-streams'
import type { TaskState } from '../../task-list/task-view'

/** Gitea's share of For you: your own open pull requests, then what's assigned to you. */
export function giteaForYouStreams(repoKey: string): TaskStream[] {
  return (
    [
      { section: 'mine', view: 'prs', filter: 'created' },
      // A pull request that is also yours shows once, under your own.
      { section: 'assigned', view: 'all', filter: 'assigned' }
    ] as const
  ).map(({ section, view, filter }) => ({
    provider: 'gitea',
    section,
    query: '',
    giteaView: view,
    giteaFilter: filter,
    params: { provider: 'gitea', view, filter, repos: repoKey }
  }))
}

/** Gitea's rows for Issues or Pull requests. */
export function giteaTabStream(
  tab: 'issues' | 'prs',
  state: TaskState,
  query: string,
  repoKey: string
): TaskStream {
  // Gitea lists merged pull requests among the closed ones; the tab tells them apart by row.
  const filter = state === 'open' ? 'all' : 'closed'
  return {
    provider: 'gitea',
    query,
    giteaView: tab,
    giteaFilter: filter,
    params: { provider: 'gitea', view: tab, filter, query, repos: repoKey }
  }
}
