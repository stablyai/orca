import { useEffect, useRef, useState } from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useAddProjectFlow } from '../../project-admission/use-add-project-flow'
import { useAddProjectBackClaim } from '../../project-admission/use-add-project-back-claim'
import { useProjectAdmissionHosts } from '../../project-admission/use-project-admission-hosts'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { WorkspaceCreation } from '../workspace-creation/use-workspace-creation'
import type { ProjectBoard } from './use-project-board'
import type { ProjectRowOwner } from './project-row-sheet-model'
import { hostRepoId } from '../repositories/twin-repo-ids'

const NO_SERVERS: ReadonlyMap<ExecutionHostId, RpcClient> = new Map()
const NO_LABELS: ReadonlyMap<ExecutionHostId, string> = new Map()

/** The item an add was started for, and the Project host its repository was looked up on. */
type AddFor = { row: GitHubProjectRow; githubHost: string | undefined }

type PendingCreate = AddFor & {
  repoId: string
  executionHost: ExecutionHostId | undefined
}

/**
 * "Not in Orca": clone the item's repository or pick the copy already on the computer, then run the
 * item's Create Workspace again. It goes on only if the added project is that repository; otherwise the
 * same sheet comes back, since a folder that isn't the repository can't take the item.
 */
export function useMobileTasksAddProject(
  model: Pick<
    ConnectionPresentationModel & ProjectBoard,
    | 'hostId'
    | 'desktopClient'
    | 'hostCapabilities'
    | 'repoListReload'
    | 'repos'
    | 'githubProjectRepoSlugReady'
  > &
    Pick<
      ProjectRowOwner,
      'createWorkspaceFromProjectRow' | 'projectRepoNotInOrca' | 'setProjectRepoNotInOrca'
    >,
  workspaceFormTarget: WorkspaceCreation['form']['target']
) {
  const {
    hostId,
    desktopClient,
    hostCapabilities,
    projectRepoNotInOrca,
    setProjectRepoNotInOrca,
    repoListReload,
    repos,
    githubProjectRepoSlugReady,
    createWorkspaceFromProjectRow
  } = model
  const label = useHostDisplay(useHostProfile(hostId)).title
  // Creates to run again once their projects list (one per add, so two adds never overwrite each other);
  // a ref, as the effect that runs them must not set state.
  const pending = useRef<PendingCreate[]>([])
  const [pendingSince, setPendingSince] = useState(0)
  const hosts = useProjectAdmissionHosts({
    client: desktopClient,
    label,
    capabilities: hostCapabilities,
    // Clone and Choose its folder add to this computer; Tasks offers no other.
    serverClients: NO_SERVERS,
    serverLabels: NO_LABELS,
    active: false
  })
  const flow = useAddProjectFlow<AddFor>({
    hosts,
    cloneScope: `task-project:${hostId}`,
    // `tag` is the item that started this add, even when a clone left running lands after another opens.
    onAdded: (repo, host, tag, current) => {
      // Added: the Not in Orca drawer closes, and the item's create runs once the project lists.
      // Only the prompt for the item that started this add closes; a later item's stays.
      if (current) {
        setProjectRepoNotInOrca((prompt) =>
          prompt && prompt.row?.id === tag?.row.id ? null : prompt
        )
      }
      if (tag) {
        pending.current = [
          ...pending.current.filter((entry) => entry.row.id !== tag.row.id),
          { ...tag, repoId: repo.id, executionHost: host.executionHost }
        ]
        setPendingSince(Date.now())
      }
      // A reread already in flight can answer from before the add; then read once more. A failed reread
      // keeps the create waiting for the next refresh.
      void repoListReload()
        .then((listed) =>
          listed.some((entry) => hostRepoId(entry.id) === repo.id) ? undefined : repoListReload()
        )
        .catch(() => undefined)
    },
    // Back from the first view shows the Not in Orca prompt again, in the same drawer.
    onExit: () => undefined
  })

  useAddProjectBackClaim(flow)

  // The reread lists the new project and resolves its GitHub identity before the item can match it.
  // One at a time: a create fills the one workspace draft, so the next waits until that draft closes.
  useEffect(() => {
    if (pending.current.length === 0 || !githubProjectRepoSlugReady || workspaceFormTarget) {
      return
    }
    const ready = pending.current.find((waiting) =>
      repos.some(
        (repo) =>
          hostRepoId(repo.id) === waiting.repoId &&
          getRepoExecutionHostId(repo) === (waiting.executionHost ?? LOCAL_EXECUTION_HOST_ID)
      )
    )
    if (!ready) {
      return
    }
    pending.current = pending.current.filter((waiting) => waiting !== ready)
    // Looks again once this create settles, for one that didn't open a draft.
    void createWorkspaceFromProjectRow(ready.row, ready.githubHost).finally(() =>
      setPendingSince(Date.now())
    )
  }, [
    createWorkspaceFromProjectRow,
    githubProjectRepoSlugReady,
    pendingSince,
    repos,
    workspaceFormTarget
  ])

  function start(way: 'clone' | 'folder'): void {
    const prompt = projectRepoNotInOrca
    if (!prompt) {
      return
    }
    const tag = prompt.row ? { row: prompt.row, githubHost: prompt.githubHost } : undefined
    flow.open(
      way,
      way === 'clone'
        ? {
            cloneUrl: `https://${prompt.githubHost ?? 'github.com'}/${prompt.owner}/${prompt.repo}.git`,
            tag
          }
        : { tag }
    )
  }

  return {
    flow,
    /** Null where the computer takes no project from the phone; the sheet then says to use the desktop. */
    hostLabel: hosts[0]?.label ?? null,
    start
  }
}

export type MobileTasksAddProject = ReturnType<typeof useMobileTasksAddProject>
