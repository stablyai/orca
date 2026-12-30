// A tab moved to another workspace keeps working in the folder it started in, so an open one holds that folder.
import { realpath } from 'node:fs/promises'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
import { workspaceOfPtyId } from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import {
  decodeSavedLocalPtyId,
  parsePtySessionId
} from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import type { WorkspaceCleanupBlocker } from '#shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupWorkspaceRef } from '#shared/workspace-cleanup/workspace-cleanup-run'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { splitWorktreeIdForFilesystem, worktreeIdsEqual } from '#shared/worktree/id'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isUsageLimitChatOpen } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import { structuredAgentSessionHostRefusal } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { agentSessionPinnedLaunchDirectory } from '../../runtime/agent-session/records/agent-session-record-launch-directory'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { listCompanionCheckouts } from './scan/workspace-cleanup-companion-checkouts'
import { checkPersistedChatsExist } from './workspace-cleanup-bot-usage-limit'
import type { WorkspaceCleanupTerminalRuntime } from './workspace-cleanup-terminal-activity'

const TERMINAL_LIST_DEADLINE_MS = 5_000

type OpenWork = { workspaceId: string; folders: (string | null | undefined)[] }

/** The workspace each open chat, terminal tab and live terminal is listed under, by the folders it works in. */
type CleanupOpenWork = ReadonlyMap<string, ReadonlySet<string>>

function folderOfWorkspace(store: RuntimeStore, workspaceId: string | null): string | undefined {
  if (workspaceId === null) {
    return undefined
  }
  return (
    readWorktreeMetaForHost(store, workspaceId, LOCAL_EXECUTION_HOST_ID)?.taskFolderRoot ??
    splitWorktreeIdForFilesystem(workspaceId)?.worktreePath
  )
}

const folderPtyStartedIn = (store: RuntimeStore, ptyId: string): string | undefined =>
  folderOfWorkspace(store, parsePtySessionId(decodeSavedLocalPtyId(ptyId)).worktreeId)

async function listOpenChats(store: RuntimeStore, signal?: AbortSignal): Promise<OpenWork[]> {
  const chats = getStructuredAgentSessionHost()?.deps.store
  if (!chats) {
    if (
      structuredAgentSessionHostRefusal() !== null ||
      (await checkPersistedChatsExist(getProfileUserDataPath(), signal)) ||
      getStructuredAgentSessionHost()
    ) {
      throw new Error('saved_chats_not_loaded')
    }
    return []
  }
  return chats.listHeldSessionIds().flatMap((sessionId): OpenWork[] => {
    // An unreadable chat never counts as visible, but its tab is still on record.
    if (!isUsageLimitChatOpen(chats, sessionId) && chats.getSessionTabId(sessionId) === null) {
      return []
    }
    const record = chats.getRecord(sessionId)
    if (!record) {
      if (chats.workspaceChatStatus(sessionId, 'retain') === 'absent') {
        return []
      }
      throw new Error('saved_chat_unreadable')
    }
    const { workspaceId, executionHostId } = record.location
    if (executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      return []
    }
    const { launchDirectory } = record
    const folders = launchDirectory
      ? [launchDirectory, agentSessionPinnedLaunchDirectory(record)]
      : [folderOfWorkspace(store, workspaceId)]
    return [{ workspaceId, folders }]
  })
}

/** Saved tabs, also ones with no process: a restarted terminal opens in its tab's start folder. */
function listOpenTerminalTabs(store: RuntimeStore): OpenWork[] {
  const session = store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
  return Object.entries(session.tabsByWorktree).flatMap(([workspaceId, tabs]) =>
    tabs.map((tab) => {
      const panes = session.terminalLayoutsByTabId?.[tab.id]?.ptyIdsByLeafId ?? {}
      const ptyIds = [...Object.values(panes), ...(tab.ptyId ? [tab.ptyId] : [])]
      return {
        workspaceId,
        folders: [tab.startupCwd, ...ptyIds.map((id) => folderPtyStartedIn(store, id))]
      }
    })
  )
}

async function listLiveTerminals(
  runtime: WorkspaceCleanupTerminalRuntime,
  store: RuntimeStore
): Promise<OpenWork[]> {
  const provider = runtime.parts.host.getLocalProvider()
  if (!provider) {
    throw new Error('terminal_provider_unavailable')
  }
  // A list scoped to one workspace leaves out what moved away from it.
  const terminals = await provider.listProcesses({
    deadlineMs: Date.now() + TERMINAL_LIST_DEADLINE_MS,
    includeUnrouted: true
  })
  return terminals.flatMap(({ id, cwd, wslDistro, worktreeId }): OpenWork[] => {
    const workspaceId = workspaceOfPtyId(id) ?? worktreeId
    // One listed nowhere belongs to the checkout it runs in, whose own terminal check reads it.
    return workspaceId
      ? [
          {
            workspaceId,
            folders: [
              wslDistro && cwd.startsWith('/') ? toWindowsWslPath(cwd, wslDistro) : cwd,
              folderPtyStartedIn(store, id)
            ]
          }
        ]
      : []
  })
}

/** Linux file names differ by case; elsewhere a wrong match only keeps a workspace. */
const foldCase = (folder: string): string =>
  process.platform === 'linux' ? folder : folder.toLowerCase()

/** A checkout under its own and its real path. On Windows a mapped drive could start a stopped WSL distro. */
async function insideCheckout(checkout: string): Promise<(folder: string) => boolean> {
  const real =
    process.platform === 'win32' ? checkout : await realpath(checkout).catch(() => checkout)
  const matchers = [checkout, real].map((path) =>
    createNormalizedPathInsideOrEqualMatcher(foldCase(path))
  )
  return (folder) => matchers.some((isInside) => isInside(folder))
}

/** Null when any part can't be read: a missing record is no proof that a folder is free. */
export async function readCleanupOpenWork(
  runtime: WorkspaceCleanupTerminalRuntime,
  store: RuntimeStore,
  signal?: AbortSignal
): Promise<CleanupOpenWork | null> {
  try {
    const open = [
      ...(await listOpenChats(store, signal)),
      ...(await listLiveTerminals(runtime, store)),
      ...listOpenTerminalTabs(store)
    ]
    const workspacesByFolder = new Map<string, Set<string>>()
    for (const { workspaceId, folders } of open) {
      for (const folder of folders) {
        if (folder) {
          const key = normalizeRuntimePathForComparison(foldCase(folder))
          const workspaces = workspacesByFolder.get(key) ?? new Set()
          workspacesByFolder.set(key, workspaces.add(physicalWorkspaceOf(workspaceId)))
        }
      }
    }
    return workspacesByFolder
  } catch (error) {
    console.warn('[workspace-cleanup] open tabs unreadable; keeping workspaces', error)
    return null
  }
}

/** Holds a workspace while a tab listed under another one works in a folder its removal deletes. */
export async function openWorkElsewhereBlocker(
  store: RuntimeStore,
  { worktreeId, path }: Pick<WorkspaceCleanupWorkspaceRef, 'worktreeId' | 'path'>,
  openWork: CleanupOpenWork | null
): Promise<WorkspaceCleanupBlocker | null> {
  if (!openWork) {
    return 'terminal-liveness-unknown'
  }
  const meta = readWorktreeMetaForHost(store, worktreeId, LOCAL_EXECUTION_HOST_ID)
  const companions = listCompanionCheckouts({ path, taskFolderMembers: meta?.taskFolderMembers })
  const deleted = [path, ...companions.map(({ member }) => member.checkoutPath)]
  if (meta?.taskFolderRoot) {
    deleted.push(meta.taskFolderRoot)
  }
  const deletes = await Promise.all(deleted.map(insideCheckout))
  for (const [folder, workspaces] of openWork) {
    if (
      deletes.some((isInside) => isInside(folder)) &&
      [...workspaces].some((workspaceId) => !worktreeIdsEqual(workspaceId, worktreeId))
    ) {
      return 'active-workspace'
    }
  }
  return null
}
