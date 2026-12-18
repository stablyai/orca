import { stat } from 'node:fs/promises'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import { agentSessionPinnedLaunchDirectory } from '../records/agent-session-record-launch-directory'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { isLocalBotHomeDirectory } from '../../../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../workspaces/catalog/workspace-selector-candidates'
import { canonicalWorkspaceDirectory } from './chat-workspace-directory'

/** Resuming a chat elsewhere would change its project context. */
export function agentSessionLaunchFolderMissing(
  launchDirectory: string
): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(
    new Error(`the folder this chat ran in no longer exists: ${launchDirectory}`),
    { reason: 'launchFolderMissing' }
  )
}

export type AgentSessionLaunchDirectoryDeps = {
  store: Pick<AgentSessionRecordStore, 'pinLaunchDirectory'>
  /** Absolute path of a workspace on this host, by the workspace's current directory policy. */
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
}

type WorkspacePathSource = Partial<Pick<AgentSessionLaunchDirectoryDeps, 'resolveWorkspacePath'>>
type SessionFolder = Pick<AgentSessionRecord, 'location' | 'launchDirectory'>

async function sessionWorkspaceRoot(
  deps: WorkspacePathSource,
  record: SessionFolder,
  options?: { workspaceOptional?: boolean }
): Promise<string | null> {
  const { workspaceId, executionHostId } = record.location
  try {
    return (await deps.resolveWorkspacePath?.(workspaceId)) ?? null
  } catch (error) {
    if (options?.workspaceOptional) {
      return null
    }
    // A registered folder can disappear from disk before the host can return its root.
    if (
      record.launchDirectory !== undefined &&
      record.location.workspaceKind === 'folder' &&
      error instanceof Error &&
      (error.message.startsWith('folder_workspace_path_missing:') ||
        error.message.startsWith('folder_workspace_path_not_directory:'))
    ) {
      return null
    }
    // A cold scan can miss a live checkout. Only the saved catalog can confirm removal.
    if (
      error instanceof Error &&
      error.message === WORKSPACE_SELECTOR_NOT_FOUND &&
      getStructuredAgentSessionHost()?.deps.isWorkspaceGone?.(workspaceId, executionHostId) === true
    ) {
      return null
    }
    throw error
  }
}

/** Only floating pins are independent. A bot's registered folder is itself a valid root. */
export async function existingAgentSessionDirectory(
  deps: WorkspacePathSource,
  record: SessionFolder,
  options?: { workspaceOptional?: boolean }
): Promise<string | null> {
  const pinned = agentSessionPinnedLaunchDirectory(record)
  const floatingPin = pinned !== undefined && isFloatingWorkspaceId(record.location.workspaceId)
  const root = floatingPin ? pinned : await sessionWorkspaceRoot(deps, record, options)
  if (root === null) {
    return null
  }
  try {
    if (pinned !== undefined && !floatingPin) {
      return await canonicalWorkspaceDirectory(root, pinned)
    }
    return (await stat(root)).isDirectory() ? root : null
  } catch (error) {
    // Only absence means the folder is gone; a permission or I/O failure is reported as itself.
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** Revalidate saved folders without pinning or changing the policy for unpinned workspaces. */
export async function agentSessionOperationDirectory(
  deps: WorkspacePathSource,
  record: SessionFolder
): Promise<string | null> {
  return record.launchDirectory === undefined
    ? sessionWorkspaceRoot(deps, record)
    : existingAgentSessionDirectory(deps, record)
}

/** Launch also repairs legacy unpinned floating chats and bot homes. */
export async function resolveAgentSessionLaunchDirectory(
  deps: AgentSessionLaunchDirectoryDeps,
  record: AgentSessionRecord
): Promise<string> {
  const resolved = await agentSessionOperationDirectory(deps, record)
  if (resolved === null) {
    throw agentSessionLaunchFolderMissing(record.launchDirectory ?? record.location.workspaceId)
  }
  const shouldPin =
    record.launchDirectory === undefined &&
    (isFloatingWorkspaceId(record.location.workspaceId) ||
      (record.location.workspaceKind === 'folder' &&
        record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
        record.location.wslDistro === null &&
        isLocalBotHomeDirectory(resolved)))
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
