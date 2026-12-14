import { stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { ChatMoveSourceParams } from '../../chat/move/chat-move-source'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { folderIdOfSelector } from '../../../../../../../shared/workspace/identity/workspace-scope'
import {
  getRepoIdFromWorktreeId,
  splitWorktreeIdForFilesystem
} from '../../../../../../../shared/worktree/id'
import { isFolderRepo } from '../../../../../../../shared/repository/repo-kind'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId
} from '../../../../../../../shared/execution-host/execution-host'
import { gitOrNull } from '../../../../../orchestration/workers/session-archive/session-archive-git'

/** What a workspace move carries, read on the host the workspace is on. */
export type WorkspaceMoveDescription = {
  kind: 'worktree' | 'folder'
  worktreeId: string
  /** The worktree's or folder's own folder name; the target rebuilds it under the same name. */
  name: string
  path: string
  /** The project by name, which the target resolves to its own clone of it. */
  repoSelector: string | null
  /** Where the target clones the project from when it has none. */
  cloneUrl: string | null
  /** A folder workspace's project group, by name. */
  group: string | null
  chats: ChatMoveSourceParams[]
  /** Chats in a turn: a move cuts it, only when forced. */
  busyChats: number
  /** Each chat's agent, for the target's login check. */
  agents: string[]
  /** Chats here that cannot move (another agent, or no conversation yet): the workspace stays for them. */
  stayingChats: number
  /** Terminals that run no moving chat: they close here and open fresh there. */
  terminalHandles: string[]
}

const MOVABLE_AGENTS = new Set(['claude', 'codex'])
const NO_EFFECTS = { effectsApplied: false } as const

function refuse(message: string): never {
  throw new OrchestrationError(
    'invalid_argument',
    `${message} No effects were applied.`,
    NO_EFFECTS
  )
}

/** The workspace's id for a selector here: an id, or a path:, name: or folder: selector. */
export async function resolveWorkspaceId(
  runtime: OrcaRuntimeService,
  selector: string
): Promise<string> {
  const folderId = folderIdOfSelector(selector)
  if (folderId) {
    return `folder:${folderId}`
  }
  const bare = selector.startsWith('id:') ? selector.slice(3) : selector
  if (splitWorktreeIdForFilesystem(bare)) {
    return bare
  }
  const worktree = await runtime.showManagedWorktree(selector, undefined, { matchFolders: true })
  return worktree.id
}

export async function describeWorkspaceHere(
  runtime: OrcaRuntimeService,
  selector: string
): Promise<WorkspaceMoveDescription> {
  const worktreeId = await resolveWorkspaceId(runtime, selector)
  const folderId = folderIdOfSelector(worktreeId)
  const place = folderId
    ? await describeFolder(runtime, folderId)
    : await describeWorktree(runtime, worktreeId)
  const chats = movableChats(runtime, worktreeId)
  if (place.kind === 'folder' && chats.sources.length > 0) {
    refuse("Chats move only with git workspaces; close this folder workspace's chats first.")
  }
  return {
    ...place,
    worktreeId,
    chats: chats.sources,
    busyChats: chats.busyChats,
    agents: chats.agents,
    stayingChats: chats.staying,
    terminalHandles: await plainTerminalHandles(runtime, worktreeId, chats.sources)
  }
}

async function describeFolder(
  runtime: OrcaRuntimeService,
  folderId: string
): Promise<
  Omit<
    WorkspaceMoveDescription,
    'worktreeId' | 'chats' | 'busyChats' | 'agents' | 'stayingChats' | 'terminalHandles'
  >
> {
  const folder = runtime.getVisibleFolderWorkspace(folderId)
  if (!folder) {
    return refuse(`Folder workspace ${folderId} is not on this host.`)
  }
  if (folder.connectionId) {
    refuse('This folder lives on an SSH host; only folders on this computer move.')
  }
  if ((folder.taskFolderMembers?.length ?? 0) > 0) {
    refuse('A multi-project task folder cannot move; move its projects one by one.')
  }
  if (
    await stat(join(folder.folderPath, '.git')).then(
      () => true,
      () => false
    )
  ) {
    refuse('This folder is a git repository: add it as a project to move it with its branch.')
  }
  const group = runtime.listProjectGroups().find((entry) => entry.id === folder.projectGroupId)
  return {
    kind: 'folder',
    name: basename(folder.folderPath),
    path: folder.folderPath,
    repoSelector: null,
    cloneUrl: null,
    group: group?.name ?? null
  }
}

async function describeWorktree(
  runtime: OrcaRuntimeService,
  worktreeId: string
): Promise<
  Omit<
    WorkspaceMoveDescription,
    'worktreeId' | 'chats' | 'busyChats' | 'agents' | 'stayingChats' | 'terminalHandles'
  >
> {
  const path = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const repo = repoId ? await runtime.showRepo(`id:${repoId}`).catch(() => null) : null
  if (!path || !repo) {
    return refuse(`Workspace ${worktreeId} is not on this host.`)
  }
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    refuse('This workspace lives on an SSH host; only workspaces on this computer move.')
  }
  if (isFolderRepo(repo)) {
    refuse('A folder project has no branch to carry; move a folder workspace of it instead.')
  }
  const cloneUrl = withoutCredentials(await gitOrNull(path, ['remote', 'get-url', 'origin']))
  return {
    kind: 'worktree',
    name: basename(path),
    path,
    repoSelector: repo.displayName ? `name:${repo.displayName}` : null,
    cloneUrl,
    group: null
  }
}

function movableChats(
  runtime: OrcaRuntimeService,
  worktreeId: string
): Pick<WorkspaceMoveDescription, 'busyChats' | 'agents'> & {
  sources: ChatMoveSourceParams[]
  staying: number
} {
  const sources: ChatMoveSourceParams[] = []
  const agents: string[] = []
  let busyChats = 0
  let staying = 0
  const store = getStructuredAgentSessionHost()?.deps.store
  for (const sessionId of store?.listVisibleSessionIds() ?? []) {
    const record = store?.getConversation(sessionId)
    if (!record || record.location.workspaceId !== worktreeId) {
      continue
    }
    if (
      !MOVABLE_AGENTS.has(record.provider) ||
      !record.providerHandleChain.at(-1)?.handle.nativeId
    ) {
      staying += 1
      continue
    }
    sources.push({ kind: 'chat', sessionId })
    agents.push(record.provider)
    busyChats += record.lastTurn?.state === 'open' ? 1 : 0
  }
  for (const row of runtime.getAgentProviderSessionRows()) {
    if (
      row.worktreeId !== worktreeId ||
      row.connectionId ||
      !row.providerSession?.id ||
      !MOVABLE_AGENTS.has(row.agentType ?? '')
    ) {
      continue
    }
    sources.push({ kind: 'terminal', paneKey: row.paneKey, worktreeId })
    agents.push(row.agentType ?? '')
    busyChats += row.state === 'working' ? 1 : 0
  }
  return { sources, agents, busyChats, staying }
}

async function plainTerminalHandles(
  runtime: OrcaRuntimeService,
  worktreeId: string,
  chats: readonly ChatMoveSourceParams[]
): Promise<string[]> {
  const chatHandles = new Set(
    chats.flatMap((chat) => {
      if (chat.kind !== 'terminal') {
        return []
      }
      try {
        return [runtime.resolveTerminalPane(chat.paneKey, worktreeId).handle]
      } catch {
        return []
      }
    })
  )
  const listed = await runtime
    .listTerminals(`id:${worktreeId}`, undefined, { alternateScreenGridPreviews: false })
    .catch(() => null)
  return (listed?.terminals ?? [])
    .filter((terminal) => terminal.worktreeId === worktreeId && terminal.exitCause === undefined)
    .map((terminal) => terminal.handle)
    .filter((handle) => !chatHandles.has(handle))
}

/** The remote's URL without a user or token in it: the target clones with its own login. */
function withoutCredentials(url: string | null): string | null {
  if (!url || !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    return url
  }
  try {
    const parsed = new URL(url)
    // An ssh user names the account, not a secret; only http(s) userinfo can hold a token.
    if (parsed.protocol.startsWith('http')) {
      parsed.username = ''
      parsed.password = ''
    }
    return parsed.toString()
  } catch {
    return null
  }
}
