import type { AppState } from '@/store/types'
import { getWorktreeLookupIndex } from '@/store/github/refresh/worktree-refresh'
import { folderGroupIndex } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getActivityThreadWorkspaceTitle } from '@/lib/workspace/activity/activity-thread-display'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeHostPart,
  parseExecutionHostId,
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'

type WorkerWorkspaceLookupState = Pick<
  AppState,
  'repos' | 'worktreesByRepo' | 'folderWorkspaces' | 'projectGroups'
>

const folderCopiesByIdCache = new WeakMap<
  readonly FolderWorkspace[],
  Map<string, FolderWorkspace[]>
>()

function getFolderWorkspaceCopiesById(
  folders: readonly FolderWorkspace[],
  folderWorkspaceId: string
): readonly FolderWorkspace[] | undefined {
  let byId = folderCopiesByIdCache.get(folders)
  if (!byId) {
    byId = new Map()
    for (const folder of folders) {
      const existing = byId.get(folder.id)
      if (existing) {
        existing.push(folder)
      } else {
        byId.set(folder.id, [folder])
      }
    }
    folderCopiesByIdCache.set(folders, byId)
  }
  return byId.get(folderWorkspaceId)
}

function canonicalRoutableHostId(value: string | null | undefined): ExecutionHostId | null {
  const parsed = parseRoutableExecutionHostId(value)
  return parsed ? (canonicalExecutionHostId(parsed.id) ?? parsed.id) : null
}

/** The catalog host where a session worker's workspace lives, or null when this window cannot identify it safely. */
export function resolveOrchestrationWorkerExecutionHostId(
  worker: Pick<OrchestrationSessionWorker, 'host' | 'hostEnvironmentId'>,
  target: RuntimeClientTarget
): ExecutionHostId | null {
  if (worker.host === 'local') {
    return canonicalRoutableHostId(executionHostIdForStructuredTarget(target))
  }
  // `hostEnvironmentId` is named by the answering host; only this computer's pairings match this catalog.
  if (worker.host !== 'remote' || target.kind !== 'local') {
    return null
  }
  const environmentId = normalizeHostPart(worker.hostEnvironmentId)
  return environmentId ? canonicalRoutableHostId(toRuntimeExecutionHostId(environmentId)) : null
}

/** The catalog host where a bot chat-tree worker's workspace lives, or null when it cannot be identified safely. */
export function resolveBotChatTreeWorkerExecutionHostId(
  worker: Pick<BotChatTreeWorker, 'host' | 'hostId' | 'note' | 'run'>,
  botHostId: ExecutionHostId
): ExecutionHostId | null {
  const canonicalBotHostId = canonicalRoutableHostId(botHostId)
  if (!canonicalBotHostId) {
    return null
  }
  if (worker.host === 'local') {
    return canonicalBotHostId
  }
  if (worker.host === 'remote') {
    if (canonicalBotHostId !== LOCAL_EXECUTION_HOST_ID) {
      return null
    }
    const remoteHost = parseRoutableExecutionHostId(worker.hostId)
    return remoteHost?.kind === 'runtime' ? canonicalRoutableHostId(remoteHost.id) : null
  }
  if (worker.host !== undefined) {
    return null
  }
  if (worker.hostId) {
    if (canonicalBotHostId !== LOCAL_EXECUTION_HOST_ID) {
      return null
    }
    const explicitHost = parseRoutableExecutionHostId(worker.hostId)
    return explicitHost?.kind === 'runtime' ? canonicalRoutableHostId(explicitHost.id) : null
  }
  // Older hosts omit `host` on dispatches (including remote ones); only non-dispatch rows stay on the bot's host.
  return worker.note === 'handed-over' ||
    worker.note === 'automation-terminal' ||
    Boolean(worker.run)
    ? canonicalBotHostId
    : null
}

/** Resolves an unstamped row's owner from its parent repo/group hosts; fails closed on multi-host conflicts without local. */
function uniqueOrLocalHost(hosts: Iterable<string>): ExecutionHostId | null {
  let uniqueHost: ExecutionHostId | null = null
  let multiple = false
  let hasLocal = false
  for (const rawHost of hosts) {
    const canonical = canonicalRoutableHostId(rawHost)
    if (!canonical) {
      return null
    }
    if (canonical === LOCAL_EXECUTION_HOST_ID) {
      hasLocal = true
    }
    if (uniqueHost === null) {
      uniqueHost = canonical
    } else if (uniqueHost !== canonical) {
      multiple = true
    }
  }
  if (uniqueHost === null) {
    return LOCAL_EXECUTION_HOST_ID
  }
  if (!multiple) {
    return uniqueHost
  }
  return hasLocal ? LOCAL_EXECUTION_HOST_ID : null
}

function worktreeCanonicalOwnerHost(
  worktree: Worktree,
  repoHostIdsByRepoId: ReadonlyMap<string, ReadonlySet<string>>
): ExecutionHostId | null {
  const runtimeOwner = worktree.runtimeOwnerEnvironmentId?.trim()
  if (runtimeOwner) {
    return canonicalRoutableHostId(toRuntimeExecutionHostId(runtimeOwner))
  }
  const explicitHost = normalizeHostPart(worktree.hostId)
  if (explicitHost) {
    return canonicalRoutableHostId(explicitHost)
  }
  const repoHosts = repoHostIdsByRepoId.get(worktree.repoId)
  return repoHosts ? uniqueOrLocalHost(repoHosts) : LOCAL_EXECUTION_HOST_ID
}

function folderCanonicalOwnerHost(
  folder: FolderWorkspace,
  projectGroups: AppState['projectGroups']
): ExecutionHostId | null {
  const explicitHost = normalizeHostPart(folder.executionHostId)
  if (explicitHost) {
    return canonicalRoutableHostId(explicitHost)
  }
  const connectionId = folder.connectionId?.trim()
  if (connectionId) {
    return toSshExecutionHostId(connectionId)
  }
  const groups = folderGroupIndex(projectGroups).byId.get(folder.projectGroupId)
  return groups && groups.length > 0
    ? uniqueOrLocalHost(groups.map(getRepoExecutionHostId))
    : LOCAL_EXECUTION_HOST_ID
}

function matchesWorkerHost(
  ownerHost: ExecutionHostId | null,
  targetHost: ExecutionHostId
): boolean {
  if (!ownerHost) {
    return false
  }
  // The local runtime manages both local and direct SSH workspaces, never paired `runtime:*` workspaces.
  if (targetHost === LOCAL_EXECUTION_HOST_ID) {
    return parseExecutionHostId(ownerHost)?.kind !== 'runtime'
  }
  return ownerHost === targetHost
}

function findWorkerWorktreeOnHost(
  state: WorkerWorkspaceLookupState,
  workspaceId: string,
  hostId: ExecutionHostId
): Worktree | null {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return null
  }
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  const lookupIndex = getWorktreeLookupIndex(state)
  const entry = lookupIndex.byId.get(worktreeId)
  if (!entry) {
    return null
  }
  let match: Worktree | null = null
  for (const worktree of entry.owners) {
    const ownerHost = worktreeCanonicalOwnerHost(worktree, lookupIndex.repoHostIdsByRepoId)
    if (!matchesWorkerHost(ownerHost, hostId)) {
      continue
    }
    if (match !== null) {
      return null
    }
    match = worktree
  }
  return match
}

function selectFolderWorkspaceNameOnHost(
  state: WorkerWorkspaceLookupState,
  folderWorkspaceId: string,
  hostId: ExecutionHostId
): string | null {
  const copies = getFolderWorkspaceCopiesById(selectFolderWorkspaces(state), folderWorkspaceId)
  if (!copies) {
    return null
  }
  let match: string | null = null
  for (const folder of copies) {
    const ownerHost = folderCanonicalOwnerHost(folder, state.projectGroups)
    if (!matchesWorkerHost(ownerHost, hostId)) {
      continue
    }
    if (match !== null) {
      return null
    }
    match = folder.name
  }
  return match
}

/** The name a worker's workspace goes by in the sidebar; null when this window does not know it on that host. */
export function selectOrchestrationWorkerWorkspaceLabel(
  state: WorkerWorkspaceLookupState,
  worktreeId: string,
  executionHostId: ExecutionHostId | null
): string | null {
  const hostId = canonicalRoutableHostId(executionHostId)
  if (!hostId) {
    return null
  }
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    return selectFolderWorkspaceNameOnHost(state, scope.folderWorkspaceId, hostId)
  }
  const worktree = findWorkerWorktreeOnHost(state, worktreeId, hostId)
  return worktree ? getActivityThreadWorkspaceTitle(worktree) : null
}

/** The branch a worker's git worktree is on for its host; null for folder workspaces or unknown hosts. */
export function selectOrchestrationWorkerWorkspaceBranch(
  state: WorkerWorkspaceLookupState,
  worktreeId: string,
  executionHostId: ExecutionHostId | null
): string | null {
  const hostId = canonicalRoutableHostId(executionHostId)
  if (!hostId) {
    return null
  }
  return findWorkerWorktreeOnHost(state, worktreeId, hostId)?.branch ?? null
}
