import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import {
  AgentSessionPreSpawnError,
  launchPreparationFailure
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import { isChatFolder } from '../records/agent-session-passive-read-folder'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import {
  isFolderWorkspaceInstanceId,
  splitWorktreeIdForFilesystem,
  worktreeIdsEqual
} from '#shared/worktree/id'
import { areRuntimePathsEqual } from '#shared/worktree/visibility/ownership'
import { isLocalBotHomeDirectory } from '../../../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { wslMovedChatLaunchFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-drive-refresh'
import { wslMovedChatSource } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { providerRelayRunLiveness } from '../../../provider-relay/provider-relay-run-liveness'
import { isWorkspaceSelectorNotFound } from '../../workspaces/catalog/workspace-selector-candidates'

/** Resuming a missing floating launch directory elsewhere would change the conversation. */
export function agentSessionLaunchFolderMissing(
  launchDirectory: string
): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(
    new Error(`the folder this chat ran in no longer exists: ${launchDirectory}`),
    { reason: 'launchFolderMissing' }
  )
}

/** A moved project's chats stay on this computer and keep starting in their old folder. */
async function assertLaunchFolderOnline(record: AgentSessionRecord, folder: string): Promise<void> {
  const { location } = record
  if (
    location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    wslMovedChatSource(location.workspaceId) !== null
  ) {
    return
  }
  try {
    assertWslBridgePathOnline(folder)
  } catch (error) {
    // An agent kept over a restart is reattached, not started; refusing would orphan it.
    if ((await providerRelayRunLiveness(record, { observe: true })) === 'gone') {
      throw launchPreparationFailure(error)
    }
  }
}

/** True when a local folder-project workspace instance runs in its own task folder rather than the project root. */
export function isDistinctLocalFolderTaskDirectory(
  location: AgentSessionExecutionLocation,
  directory: string
): boolean {
  if (
    location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    location.wslDistro !== null ||
    location.workspaceKind !== 'git-worktree' ||
    !isFolderWorkspaceInstanceId(location.workspaceId) ||
    !directory ||
    parseWslUncPath(directory)
  ) {
    return false
  }
  const projectPath = splitWorktreeIdForFilesystem(location.workspaceId)?.worktreePath
  return Boolean(projectPath && !areRuntimePathsEqual(directory, projectPath))
}

/** Pins pre-existing unpinned task-folder chats before workspace metadata is removed, so chat cleanup can locate their deleted folder. */
export async function pinRemovedFolderTaskChatLaunchDirectories(
  worktreeId: string,
  taskFolderRoot: string
): Promise<void> {
  const root = taskFolderRoot.trim()
  if (
    !root ||
    !isDistinctLocalFolderTaskDirectory(
      {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: worktreeId,
        workspaceKind: 'git-worktree'
      },
      root
    )
  ) {
    return
  }
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return
  }
  for (const record of host.deps.store.listRecords('deletion')) {
    if (
      record.launchDirectory === undefined &&
      record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
      record.location.wslDistro === null &&
      record.location.workspaceKind === 'git-worktree' &&
      worktreeIdsEqual(record.location.workspaceId, worktreeId)
    ) {
      await host.deps.store.pinLaunchDirectory(record.sessionId, root).catch(() => {})
    }
  }
}

export type AgentSessionLaunchDirectoryDeps = {
  store: Pick<AgentSessionRecordStore, 'pinLaunchDirectory'>
  /** Absolute path of a workspace on this host, by the workspace's current directory policy. */
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
}

/** Resume a pinned folder (a floating chat's, or the sub-folder an adopted conversation ran in) and
 * refuse if it disappeared. Unpinned worktree/folder ids resolve by id; legacy unpinned floating
 * records are repaired on launch. */
export async function resolveAgentSessionLaunchDirectory(
  deps: AgentSessionLaunchDirectoryDeps,
  record: AgentSessionRecord
): Promise<string> {
  const pinned = record.launchDirectory
  const { workspaceId, executionHostId } = record.location
  const movedFolder =
    executionHostId === LOCAL_EXECUTION_HOST_ID
      ? await wslMovedChatLaunchFolder(workspaceId, pinned).catch((error) => {
          throw launchPreparationFailure(error)
        })
      : null
  if (pinned !== undefined) {
    const folder = movedFolder ?? pinned
    // Before the folder check, which would read the offline share.
    await assertLaunchFolderOnline(record, folder)
    if (!(await isChatFolder(folder))) {
      throw agentSessionLaunchFolderMissing(folder)
    }
    return folder
  }
  if (movedFolder !== null) {
    return movedFolder
  }
  const resolved = await deps.resolveWorkspacePath(workspaceId).catch((error) => {
    // A failed scan can miss a live checkout too, so the saved catalog must also say it is gone.
    throw isWorkspaceSelectorNotFound(error) &&
      getStructuredAgentSessionHost()?.deps.isWorkspaceGone?.(workspaceId, executionHostId) === true
      ? agentSessionLaunchFolderMissing(workspaceId)
      : error
  })
  await assertLaunchFolderOnline(record, resolved)
  const shouldPin =
    record.launchDirectory === undefined &&
    (isFloatingWorkspaceId(record.location.workspaceId) ||
      (record.location.workspaceKind === 'folder' &&
        record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
        record.location.wslDistro === null &&
        isLocalBotHomeDirectory(resolved)) ||
      isDistinctLocalFolderTaskDirectory(record.location, resolved))
  if (shouldPin) {
    try {
      await deps.store.pinLaunchDirectory(record.sessionId, resolved)
    } catch (error) {
      // Pin failure cannot block launch; a later launch can retry.
      console.warn('[agent-session] launch directory pin failed', record.sessionId, error)
    }
  }
  return resolved
}
