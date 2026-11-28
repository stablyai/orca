import { useEffect, useState } from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useAddProjectFlow } from '../../project-admission/use-add-project-flow'
import { useProjectAdmissionHosts } from '../../project-admission/use-project-admission-hosts'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'

type PendingCreate = {
  row: GitHubProjectRow
  repoId: string
  executionHost: ExecutionHostId | undefined
}

/**
 * "Not in Orca": clone the item's repository or pick the copy already on the computer, then run the
 * item's Create Workspace again. It goes on only if the added project is that repository; otherwise the
 * same sheet comes back, since a folder that isn't the repository can't take the item.
 */
export function useMobileTasksAddProject(model: ConnectionPresentationModel) {
  const {
    hostId,
    desktopClient,
    hostCapabilities,
    serverClients,
    serverLabels,
    projectRepoNotInOrca,
    setProjectRepoNotInOrca,
    repoListReload,
    repos,
    githubProjectRepoSlugReady,
    createWorkspaceFromProjectRow
  } = model
  const label = useHostDisplay(useHostProfile(hostId)).title
  const [visible, setVisible] = useState(false)
  const [row, setRow] = useState<GitHubProjectRow | null>(null)
  const [pending, setPending] = useState<PendingCreate | null>(null)
  const hosts = useProjectAdmissionHosts({
    client: desktopClient,
    label,
    capabilities: hostCapabilities,
    serverClients,
    serverLabels,
    active: projectRepoNotInOrca != null || visible
  })
  const flow = useAddProjectFlow({
    hosts,
    onAdded: (repo, host) => {
      setVisible(false)
      if (row) {
        setPending({ row, repoId: repo.id, executionHost: host.executionHost })
      }
      void repoListReload()
    },
    onExit: () => setVisible(false)
  })

  // The reread lists the new project and resolves its GitHub identity before the item can match it.
  const listed =
    pending !== null &&
    repos.some(
      (repo) =>
        repo.id === pending.repoId &&
        getRepoExecutionHostId(repo) === (pending.executionHost ?? LOCAL_EXECUTION_HOST_ID)
    )
  useEffect(() => {
    if (pending && listed && githubProjectRepoSlugReady) {
      setPending(null)
      void createWorkspaceFromProjectRow(pending.row)
    }
  }, [createWorkspaceFromProjectRow, githubProjectRepoSlugReady, listed, pending])

  function start(way: 'clone' | 'folder'): void {
    const prompt = projectRepoNotInOrca
    if (!prompt) {
      return
    }
    setRow(prompt.row ?? null)
    setProjectRepoNotInOrca(null)
    setVisible(true)
    flow.open(
      way,
      way === 'clone'
        ? {
            cloneUrl: `https://${prompt.githubHost ?? 'github.com'}/${prompt.owner}/${prompt.repo}.git`
          }
        : {}
    )
  }

  return {
    flow,
    visible,
    /** Null where the computer takes no project from the phone; the sheet then says to use the desktop. */
    hostLabel: hosts[0]?.label ?? null,
    start
  }
}

export type MobileTasksAddProject = ReturnType<typeof useMobileTasksAddProject>
