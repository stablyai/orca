import { useEffect, useRef, useState } from 'react'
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
  // The create to run again once its project lists; a ref, as the effect that runs it must not set state.
  const pending = useRef<PendingCreate | null>(null)
  const [pendingSince, setPendingSince] = useState(0)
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
        pending.current = { row, repoId: repo.id, executionHost: host.executionHost }
        setPendingSince(Date.now())
      }
      void repoListReload()
    },
    onExit: () => setVisible(false)
  })

  // The reread lists the new project and resolves its GitHub identity before the item can match it.
  useEffect(() => {
    const waiting = pending.current
    if (!waiting || !githubProjectRepoSlugReady) {
      return
    }
    const listed = repos.some(
      (repo) =>
        repo.id === waiting.repoId &&
        getRepoExecutionHostId(repo) === (waiting.executionHost ?? LOCAL_EXECUTION_HOST_ID)
    )
    if (listed) {
      pending.current = null
      void createWorkspaceFromProjectRow(waiting.row)
    }
  }, [createWorkspaceFromProjectRow, githubProjectRepoSlugReady, pendingSince, repos])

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
