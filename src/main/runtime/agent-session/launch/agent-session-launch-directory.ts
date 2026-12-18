import { realpath, stat } from 'node:fs/promises'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import { agentSessionPinnedLaunchDirectory } from '../records/agent-session-record-launch-directory'
import {
  isNativeLocalLocation,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { isLocalBotHomeDirectory } from '../../../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../workspaces/catalog/workspace-selector-candidates'
import { isCanonicalPathContained } from '../../workspaces/task-folder/task-folder-symlink'
import { canonicalWorkspaceDirectory, type ChatLaunchDirectory } from './chat-workspace-directory'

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
  resolveWorkspacePath: (workspaceId: string, fallback?: 'saved') => Promise<string>
}

type WorkspacePathSource = Partial<Pick<AgentSessionLaunchDirectoryDeps, 'resolveWorkspacePath'>>
type SessionFolder = Pick<
  AgentSessionRecord,
  'location' | 'launchDirectory' | 'launchDirectoryIsCanonical'
>
type DirectoryOptions = { workspaceOptional?: boolean; allowSavedRoot?: boolean }

async function sessionWorkspaceRoot(
  deps: WorkspacePathSource,
  record: SessionFolder,
  options?: DirectoryOptions
): Promise<string | null> {
  const { workspaceId, executionHostId } = record.location
  try {
    if (
      options?.allowSavedRoot &&
      record.launchDirectory &&
      isNativeLocalLocation(record.location)
    ) {
      return (await deps.resolveWorkspacePath?.(workspaceId, 'saved')) ?? null
    }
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
async function existingSessionFolders(
  deps: WorkspacePathSource,
  record: SessionFolder,
  options?: DirectoryOptions
): Promise<ChatLaunchDirectory | null> {
  const pinned = agentSessionPinnedLaunchDirectory(record)
  const floatingPin = pinned !== undefined && isFloatingWorkspaceId(record.location.workspaceId)
  const root = floatingPin ? pinned : await sessionWorkspaceRoot(deps, record, options)
  if (root === null) {
    return null
  }
  try {
    if (pinned !== undefined && !floatingPin) {
      return await canonicalWorkspaceDirectory(
        root,
        pinned,
        record.launchDirectoryIsCanonical ? 'pinned' : 'legacy'
      )
    }
    return (await stat(root)).isDirectory() ? { cwd: root, workspaceRoot: root } : null
  } catch (error) {
    // Only absence means the folder is gone; a permission or I/O failure is reported as itself.
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

export async function existingAgentSessionDirectory(
  deps: WorkspacePathSource,
  record: SessionFolder,
  options?: Pick<DirectoryOptions, 'workspaceOptional'>
): Promise<string | null> {
  // At-rest operations and existing conversations can revalidate a saved local root.
  return (
    (await existingSessionFolders(deps, record, { ...options, allowSavedRoot: true }))?.cwd ?? null
  )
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

/** A scoped chat snapshots its own checkout but can write anywhere in the workspace. */
export async function agentSessionRewindDirectory(
  deps: WorkspacePathSource,
  record: SessionFolder,
  launch?: ChatLaunchDirectory
) {
  const pin = !isFloatingWorkspaceId(record.location.workspaceId) && record.launchDirectory
  if (!pin || !launch) {
    const cwd = await agentSessionOperationDirectory(deps, record)
    // During startup a pin identifies the checkout, but its full write scope is unknown.
    return cwd ? { cwd, workspaceRoot: pin ? null : cwd } : null
  }
  if (record.location.workspaceKind === 'git-worktree') {
    // Keep an active writer visible even during a cold Git catalog scan.
    const cwd = await realpath(pin)
    return cwd === launch.cwd && (await stat(cwd)).isDirectory() ? launch : null
  }
  // A folder registration can move without restarting the writer. Protect both roots.
  const current = await existingSessionFolders(deps, record, { allowSavedRoot: true })
  if (current?.cwd !== launch.cwd) {
    return null
  }
  return isCanonicalPathContained(current.workspaceRoot, launch.workspaceRoot) ? launch : current
}

/** Launch also repairs legacy unpinned floating chats and bot homes. */
export async function resolveAgentSessionLaunchDirectory(
  deps: AgentSessionLaunchDirectoryDeps,
  record: AgentSessionRecord,
  remember?: (sessionId: string, cwd: string, workspaceRoot: string) => void
): Promise<string> {
  const pinned = record.launchDirectory !== undefined
  const folders = pinned
    ? await existingSessionFolders(deps, record, {
        // Portable rewinds and forks keep conversation history without a provider handle.
        allowSavedRoot:
          record.providerHandleChain.length > 0 ||
          record.providerContextBoundary !== undefined ||
          record.forkedFrom?.portable === true
      })
    : null
  const resolved = pinned ? (folders?.cwd ?? null) : await sessionWorkspaceRoot(deps, record)
  if (resolved === null) {
    throw agentSessionLaunchFolderMissing(record.launchDirectory ?? record.location.workspaceId)
  }
  const floating = isFloatingWorkspaceId(record.location.workspaceId)
  if (folders && !floating) {
    remember?.(record.sessionId, folders.cwd, folders.workspaceRoot)
  }
  const shouldPin =
    !pinned &&
    (floating ||
      (record.location.workspaceKind === 'folder' &&
        record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
        record.location.wslDistro === null &&
        isLocalBotHomeDirectory(resolved)))
  if (shouldPin) {
    try {
      await deps.store.pinLaunchDirectory(record.sessionId, resolved)
      if (remember && !floating) {
        const home = await realpath(resolved)
        remember(record.sessionId, home, home)
      }
    } catch (error) {
      // Pin failure cannot block launch; a later launch can retry.
      console.warn('[agent-session] launch directory pin failed', record.sessionId, error)
    }
  }
  return resolved
}
