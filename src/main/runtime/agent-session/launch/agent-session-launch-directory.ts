import { assertThreadDirectory } from './thread-directory'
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

/** Resuming a missing floating launch directory elsewhere would change the conversation. */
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

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    // Only absence means the folder is gone; a permission or I/O failure is reported as itself.
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

/** Resume a pinned folder (a floating chat's, or the sub-folder an adopted conversation ran in) and
 * refuse if it disappeared. Unpinned worktree/folder ids resolve by id; legacy unpinned floating
 * records are repaired on launch. */
export async function resolveAgentSessionLaunchDirectory(
  deps: AgentSessionLaunchDirectoryDeps,
  record: AgentSessionRecord
): Promise<string> {
  if (record.threadDirectory) {
    const { path } = record.threadDirectory
    try {
      await assertThreadDirectory(record, deps.resolveWorkspacePath)
    } catch (error) {
      if (!(await isDirectory(path))) {
        throw agentSessionLaunchFolderMissing(path)
      }
      throw error
    }
    return path
  }
  const pinned = agentSessionPinnedLaunchDirectory(record)
  if (pinned !== undefined) {
    if (!(await isDirectory(pinned))) {
      throw agentSessionLaunchFolderMissing(pinned)
    }
    return pinned
  }
  const { workspaceId, executionHostId } = record.location
  const resolved = await deps.resolveWorkspacePath(workspaceId).catch((error) => {
    // A failed scan can miss a live checkout too, so the saved catalog must also say it is gone.
    throw error instanceof Error &&
      error.message === WORKSPACE_SELECTOR_NOT_FOUND &&
      getStructuredAgentSessionHost()?.deps.isWorkspaceGone?.(workspaceId, executionHostId) === true
      ? agentSessionLaunchFolderMissing(workspaceId)
      : error
  })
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

// seal 等待期间可能替换目录或工作区映射，不再复用最初解析的路径。
export async function verifySealedDirectory(
  record: AgentSessionRecord,
  latest: AgentSessionRecord,
  deps: AgentSessionLaunchDirectoryDeps,
  cwd: string
) {
  if (
    record.threadDirectory &&
    (!latest.threadDirectory || (await resolveAgentSessionLaunchDirectory(deps, latest)) !== cwd)
  ) {
    throw new Error('thread_launch_directory_changed')
  }
}

/** The first call's arguments decide. */
export function once<A extends unknown[], T>(read: (...args: A) => T): (...args: A) => T {
  let result: { value: T } | null = null
  return (...args) => (result ??= { value: read(...args) }).value
}
