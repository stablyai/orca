import type { QueryClient } from '@tanstack/react-query'
import type { ServerWorkspaces } from '../../worktree/execution-hosts/server-workspaces'
import {
  recordServerProjectRemoval,
  withoutRemovedServerProjects
} from '../../worktree/execution-hosts/server-project-removals'
import { hostServerWorkspacesQuery } from './host-list-queries'

/** A server project removed from this phone leaves every desk's stored rows now, and every later
 *  server-row answer until its server answers a read sent after the removal. */
export function forgetRemovedServerProject(
  queryClient: QueryClient,
  project: { serverHostId: string; repoId: string }
): void {
  recordServerProjectRemoval(project.serverHostId, project.repoId)
  queryClient.setQueriesData<ServerWorkspaces>(
    {
      queryKey: ['orca'],
      predicate: (query) => query.queryKey[2] === hostServerWorkspacesQuery.family
    },
    (data) => data && withoutRemovedServerProjects(data)
  )
}
