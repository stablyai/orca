import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import type { CreatedWorkspaceWarning } from '../../../host-new-worktree-session-route'
import type { Repo as SharedRepo } from '../../../../../src/shared/repository/repo-types'
import type { StartedThread } from '../../launcher/start-launcher-thread'
import type { Worktree } from '../../../worktree/workspace-list/workspace-list-types'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { resolveRepoBadgeColor } from '../../../../../src/shared/repository/appearance/repo-badge-color'
import type { NewWorkspaceProjectActivity } from '../../source-selection/presentation/new-workspace-project-recency'

export type MobileWorkspaceRepo = Pick<SharedRepo, 'id' | 'displayName' | 'path'> &
  Partial<
    Pick<
      SharedRepo,
      | 'badgeColor'
      | 'connectionId'
      | 'executionHostId'
      | 'kind'
      | 'upstream'
      | 'repoIcon'
      | 'gitRemoteIdentity'
      | 'hiddenAt'
      | 'hookSettings'
      | 'projectGroupId'
    >
  >

/** Opened from a folder's empty state: that repo and name, created attached to the folder. */
export type NewWorktreeFolderLaunch = {
  repoId: string
  /** The repo's host, so a same-id copy on another host isn't picked. */
  executionHostId: ExecutionHostId
  name: string
  /** The folder's workspace key, `folder:<id>`. */
  parentWorkspace: string
  submit: NewWorktreeFolderSubmit
}

/** A folder's create, kept from admission until its outcome is known. */
export type NewWorktreeFolderSubmission = {
  settle: (outcome: 'created' | 'uncertain' | 'failed' | 'cancelled') => void
}

/** How the folder screen owns its composer's creates. */
export type NewWorktreeFolderSubmit = {
  /** Admits a create for the picked repo before anything is sent; null while another is out for it. */
  begin: (repo: MobileWorkspaceRepo) => NewWorktreeFolderSubmission | null
  /** False once the folder screen is left: the create runs on, without haptics. */
  presenting: () => boolean
}

export type NewWorktreeModalProps = {
  visible: boolean
  client: RpcClient | null
  /** The desktop's servers this phone can reach now; their repos are offered and created there. */
  serverClients?: ReadonlyMap<ExecutionHostId, RpcClient>
  /** Which Orca each server is, so one the phone also pairs with isn't listed twice. */
  installationByServer?: ReadonlyMap<ExecutionHostId, string>
  hostId?: string
  /** The paired computer's capabilities: whether it takes new projects from the phone, and relays them. */
  hostCapabilities?: readonly string[]
  /** The host list's badge labels, so a run target reads as its row does. */
  hostLabelById?: ReadonlyMap<ExecutionHostId, string>
  /** The computer's workspaces: paths and branches in use, and places a thread can start. */
  existingWorktrees?: readonly Worktree[]
  /** Workspaces on the desktop and its servers; the Project picker lists the most recently active projects first. */
  projectActivity?: readonly NewWorkspaceProjectActivity[]
  openExternalUrl: (url: string) => void
  /** `executionHost` names the server the workspace was created on; absent for the desktop's own. */
  onCreated: (
    worktreeId: string,
    name: string,
    warning?: CreatedWorkspaceWarning,
    executionHost?: ExecutionHostId
  ) => void
  /** Set where a thread can also start in a workspace that is there, or with a bot. */
  onThreadStarted?: (thread: StartedThread, executionHost?: ExecutionHostId) => void
  /** The form closes once a create is sent. Unset where closing would end the page the create runs in. */
  closesOnSend?: boolean
  onClose: (reason: 'cancel' | 'started') => void
  folderLaunch?: NewWorktreeFolderLaunch
}

export type SetupRunPolicy = 'ask' | 'run-by-default' | 'skip-by-default'

export type SetupHookDetails = {
  repoId: string
  command: string | null
  source: string | null
  runPolicy: SetupRunPolicy
  /** The host reported a setup script (not only default tabs) that an agent can wait for. */
  agentCanWaitForSetup: boolean
}

export function getMobileWorkspaceRepoBadgeColor(repo: MobileWorkspaceRepo | null): string {
  return resolveRepoBadgeColor(repo?.badgeColor)
}
