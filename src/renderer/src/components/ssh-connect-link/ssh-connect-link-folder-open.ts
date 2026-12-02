import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isConnectingSshStatus } from '@/ssh/ssh-connection-recoverability'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { SshConnectionState } from '../../../../shared/remote-runtime/ssh/ssh-types'
import {
  findSshServerFolderProject,
  sshHostServerEnvironmentId
} from './ssh-connect-link-folder-project'

// A first connect may install the host's Orca server, so this covers a slow download.
const SSH_HOST_SERVER_WAIT_MS = 5 * 60_000

// 'connect': the host is no longer connected or connecting. 'wait': no state, or no server in time.
type ServerWait = { environmentId: string } | { unserved: true } | { failed: 'connect' | 'wait' }

function serverWaitFor(state: SshConnectionState | null | undefined): ServerWait | null {
  const environmentId = sshHostServerEnvironmentId(state ?? undefined)
  if (environmentId) {
    return { environmentId }
  }
  if (!state) {
    return { failed: 'wait' }
  }
  if (
    isConnectingSshStatus(state.status) ||
    (state.status === 'connected' && state.managedServer?.kind === 'setting-up')
  ) {
    return null
  }
  return state.status === 'connected' ? { unserved: true } : { failed: 'connect' }
}

/** Waits for the connected host's Orca server, where projects on that host live. */
async function waitForSshHostServer(targetId: string): Promise<ServerWait> {
  // Why main's state: the store hears of the finished connect by broadcast, which may lag.
  const fresh = await window.api.ssh.getState({ targetId }).catch(() => null)
  const first = serverWaitFor(fresh)
  if (first) {
    return first
  }
  return new Promise((resolve) => {
    let settled = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    let unsubscribe: (() => void) | undefined
    const finish = (result: ServerWait): void => {
      if (settled) {
        return
      }
      settled = true
      if (timeout) {
        clearTimeout(timeout)
      }
      unsubscribe?.()
      resolve(result)
    }
    const check = (): void => {
      const result = serverWaitFor(useAppStore.getState().sshConnectionStates.get(targetId))
      if (result) {
        finish(result)
      }
    }
    // Only this host's own updates: its store entry may predate the connect main just finished.
    unsubscribe = useAppStore.subscribe((state, previous) => {
      if (state.sshConnectionStates.get(targetId) !== previous.sshConnectionStates.get(targetId)) {
        check()
      }
    })
    if (settled) {
      unsubscribe()
      return
    }
    timeout = setTimeout(() => finish({ failed: 'wait' }), SSH_HOST_SERVER_WAIT_MS)
  })
}

/** Lands on the project's own workspace for that folder, the one a new chat or agent starts in. */
export async function revealSshLinkedFolderProject(
  repo: Pick<Repo, 'id' | 'path'>,
  environmentId: string
): Promise<void> {
  const executionHostId = toRuntimeExecutionHostId(environmentId)
  const findWorkspace = () => {
    const worktrees = (selectWorktreesByRepo(useAppStore.getState())[repo.id] ?? []).filter(
      (worktree) => worktree.hostId === executionHostId
    )
    return worktrees.find((worktree) => worktree.path === repo.path) ?? worktrees[0]
  }
  let workspace = findWorkspace()
  if (!workspace) {
    await useAppStore.getState().fetchWorktrees(repo.id, { executionHostId })
    workspace = findWorkspace()
  }
  if (workspace) {
    activateAndRevealWorktree(workspace.id, {
      navigationIntent: 'user-open',
      sidebarRevealBehavior: 'auto',
      executionHostId
    })
  }
}

function toastCannotOpenFolder(request: { alias: string; path: string }, detail: string): void {
  toast.error(
    translate('sshConnectLink.noServer', 'Orca can’t open {{path}} on {{alias}}', {
      path: request.path,
      alias: request.alias
    }),
    { id: 'ssh-connect-link-no-server', description: detail }
  )
}

/** After the user said yes: waits for the host's server, then opens the folder's project there, adding it if new. */
export async function openSshLinkedFolder(request: {
  alias: string
  targetId: string
  path: string
  /** The link connected the host itself, so a failed connect already showed why. */
  connected: boolean
}): Promise<void> {
  const server = await waitForSshHostServer(request.targetId)
  if ('failed' in server) {
    if (server.failed === 'connect' && request.connected) {
      return
    }
    toastCannotOpenFolder(
      request,
      translate(
        'sshConnectLink.waitFailedDetail',
        'Orca’s server on that host didn’t become ready. Open the link again to retry.'
      )
    )
    return
  }
  if ('unserved' in server) {
    toastCannotOpenFolder(
      request,
      translate(
        'sshConnectLink.noServerDetail',
        'Projects on an SSH host live in its Orca server, which isn’t running there.'
      )
    )
    return
  }
  const store = useAppStore.getState()
  const known = findSshServerFolderProject(store.repos, server.environmentId, request.path)
  if (known) {
    await revealSshLinkedFolderProject(known, server.environmentId)
    return
  }
  // The Add Project dialog's own path for a folder on a host's server: add, then reveal it.
  await store.addNonGitFolder(request.path, { runtimeEnvironmentId: server.environmentId })
}
