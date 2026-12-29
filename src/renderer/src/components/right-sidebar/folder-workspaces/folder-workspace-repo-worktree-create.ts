import { refreshGitBashBeforeCreate } from '@/lib/workspace/creation/setup/refresh-git-bash-before-create'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { readWorktreeCreateTimeoutSeconds } from '@/lib/workspace/creation/worktree-create-timeout'
import { showWorktreeCreateTimeoutToast } from '@/lib/workspace/creation/worktree-create-timeout-toast'
import { SETUP_DECISION_REQUIRED } from '@/lib/workspace/creation/pending-worktree-creation'
import { getRepoWorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import { confirmWorkspaceSetupDecision } from '@/lib/workspace/creation/setup/workspace-setup-trust'
import { pickApprovedSetupHashes } from '../../../../../shared/worktree/creation/approved-setup-hashes'
import { setupHooksCreateSource } from '../../../../../shared/worktree/setup-hooks-create-source'
import { runtimeTargetSupportsCapability } from '@/runtime/rpc/compatibility/runtime-target-capability'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { WORKTREE_CREATE_EXACT_NAME_TAKEN_CODE } from '../../../../../shared/new-workspace/worktree-create-collision'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { WORKTREE_CREATE_EXACT_NAME_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

const pendingCreates = new Set<string>()
const pendingListeners = createListenerSet()
let pendingVersion = 0

function pendingKey(folderWorkspace: FolderWorkspace, repo: Repo): string {
  return [folderWorkspace.executionHostId ?? '', folderWorkspace.id, repo.id].join('\0')
}

function setPending(key: string, pending: boolean): void {
  if (pending) {
    pendingCreates.add(key)
  } else {
    pendingCreates.delete(key)
  }
  pendingVersion += 1
  pendingListeners.notify()
}

export const subscribeFolderRepoCreates = pendingListeners.subscribe

export function getFolderRepoCreatesVersion(): number {
  return pendingVersion
}

/** Shared by the three panels, so switching panels mid-create can't start a second one. */
export function isFolderRepoCreatePending(folderWorkspace: FolderWorkspace, repo: Repo): boolean {
  return pendingCreates.has(pendingKey(folderWorkspace, repo))
}

/**
 * Creates a worktree named after the folder workspace in one of its repositories. Creation takes
 * the active folder as its parent and doesn't navigate, so the new section appears in place.
 */
export async function createFolderRepoWorktree(
  folderWorkspace: FolderWorkspace,
  repo: Repo
): Promise<void> {
  const key = pendingKey(folderWorkspace, repo)
  if (pendingCreates.has(key)) {
    return
  }
  setPending(key, true)
  refreshGitBashBeforeCreate()
  try {
    await createWhileStillInFolder(folderWorkspace, repo)
  } finally {
    setPending(key, false)
  }
}

async function createWhileStillInFolder(
  folderWorkspace: FolderWorkspace,
  repo: Repo
): Promise<void> {
  const name = folderWorkspace.name.trim()
  const hostId = getRepoExecutionHostId(repo)
  const folderHostId = useAppStore.getState().activeWorkspaceExecutionHostId
  // The parent is the active folder at create time; a user who moved on keeps their new view.
  const stillInFolder = (): boolean => {
    const state = useAppStore.getState()
    return (
      state.activeWorkspaceKey === folderWorkspaceKey(folderWorkspace.id) &&
      state.activeWorkspaceExecutionHostId === folderHostId
    )
  }
  // The same target createWorktree resolves for this host; only that host can promise an exact name.
  const supported = await runtimeTargetSupportsCapability(
    runtimeRpcTargetForAuthorityKey(hostId) ?? { kind: 'local' },
    WORKTREE_CREATE_EXACT_NAME_RUNTIME_CAPABILITY
  )
  if (!stillInFolder()) {
    return
  }
  const store = useAppStore.getState()
  const showComposer = (): void =>
    store.openModal('new-workspace-composer', {
      initialRepoId: repo.id,
      initialWorkspaceTarget: getRepoWorkspaceCreationTargetHint(repo, store.projectHostSetups),
      prefilledName: name,
      telemetrySource: 'sidebar'
    })
  const openComposer = (): void => {
    if (stillInFolder()) {
      showComposer()
    }
  }
  if (!supported) {
    openComposer()
    return
  }
  const confirmedSetup = await confirmWorkspaceSetupDecision(
    useAppStore.getState,
    repo.id,
    'inherit',
    hostId,
    () => !stillInFolder(),
    undefined,
    setupHooksCreateSource({})
  )
  if (confirmedSetup === 'cancelled' || !stillInFolder()) {
    return
  }
  try {
    await store.createWorktree({
      repoId: repo.id,
      name,
      setupDecision: confirmedSetup.setupDecision,
      telemetrySource: 'sidebar',
      options: {
        executionHostId: hostId,
        branchIntent: 'create-exact',
        ...pickApprovedSetupHashes(confirmedSetup)
      }
    })
    toast.success(
      translate(
        'auto.components.rightSidebar.FolderWorkspaceEmptyState.created',
        'Created worktree {{name}} in {{repo}}',
        { name, repo: repo.displayName }
      )
    )
  } catch (error) {
    // Both refusals come before anything is created; the composer lets the user pick a name or run/skip.
    // Local IPC wraps the message ("Error invoking remote method …"); RPC delivers it bare.
    if (
      hasRuntimeRpcErrorCode(error, WORKTREE_CREATE_EXACT_NAME_TAKEN_CODE) ||
      readIpcErrorDetail(error) === SETUP_DECISION_REQUIRED
    ) {
      openComposer()
      return
    }
    const timeoutSeconds = readWorktreeCreateTimeoutSeconds(error)
    if (timeoutSeconds !== null) {
      showWorktreeCreateTimeoutToast({
        name,
        timeout: { seconds: timeoutSeconds, again: false },
        action: {
          label: translate('components.workspace.creation.timeout.chooseFolders', 'Choose folders'),
          onClick: (dismiss) => {
            dismiss()
            showComposer()
          }
        }
      })
      return
    }
    toast.error(
      readIpcErrorDetail(error) ||
        translate(
          'auto.components.rightSidebar.FolderWorkspaceEmptyState.createFailed',
          'Could not create a worktree in {{repo}}.',
          { repo: repo.displayName }
        )
    )
  }
}
