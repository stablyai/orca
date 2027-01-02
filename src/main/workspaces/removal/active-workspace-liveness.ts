import { getRepoIdFromWorktreeId, worktreeIdentityKey } from '#shared/worktree/id'

/** Whether any live terminal or chat agent still runs in a local workspace. */
export type WorkspaceActivityVerdict = 'yes' | 'no' | 'unknown'

type TerminalActivitySource = {
  isReady: () => boolean
  hasLive: (worktreeId: string) => boolean
  listActiveForRepo: (repoId: string) => string[]
}

type ChatActivitySource = {
  verdict: (worktreeId: string) => WorkspaceActivityVerdict
  listActiveForRepo: (repoId: string) => string[]
}

type ActiveWorkspaceRelist = (repoId: string) => void

let terminalSource: TerminalActivitySource | null = null
let chatSource: ChatActivitySource | null = null
let relistRepo: ActiveWorkspaceRelist | null = null

/** Projects whose listing saw an unlisted or prunable workspace before activity sources answered. */
const reposAwaitingAnswer = new Set<string>()
/** Workspaces currently shown with `folderMissing: true`, keyed by normalized identity. */
const missingFolderByKey = new Map<string, string>()

export function registerTerminalActivitySource(source: TerminalActivitySource | null): () => void {
  terminalSource = source
  return () => {
    if (terminalSource === source) {
      terminalSource = null
    }
  }
}

export function registerChatActivitySource(source: ChatActivitySource | null): () => void {
  chatSource = source
  return () => {
    if (chatSource === source) {
      chatSource = null
    }
  }
}

export function registerActiveWorkspaceRelist(relist: ActiveWorkspaceRelist | null): () => void {
  relistRepo = relist
  return () => {
    if (relistRepo === relist) {
      relistRepo = null
    }
  }
}

export function workspaceActivityVerdict(worktreeId: string): WorkspaceActivityVerdict {
  const terminal = terminalSource
  const chat = chatSource
  if (!terminal && !chat) {
    return 'no'
  }
  const hasTerminal = terminal?.hasLive(worktreeId) === true
  if (hasTerminal) {
    return 'yes'
  }
  const chatVerdict: WorkspaceActivityVerdict = chat ? chat.verdict(worktreeId) : 'no'
  if (chatVerdict === 'yes') {
    return 'yes'
  }
  if ((terminal && !terminal.isReady()) || chatVerdict === 'unknown') {
    return 'unknown'
  }
  return 'no'
}

export function listActiveLocalWorkspaceIdsForRepo(repoId: string): string[] {
  const terminalIds = terminalSource?.listActiveForRepo(repoId) ?? []
  const chatIds = chatSource?.listActiveForRepo(repoId) ?? []
  if (terminalIds.length === 0) {
    return chatIds
  }
  if (chatIds.length === 0) {
    return terminalIds
  }
  const seen = new Set<string>()
  const combined: string[] = []
  for (const id of [...terminalIds, ...chatIds]) {
    const key = worktreeIdentityKey(id)
    if (!seen.has(key)) {
      seen.add(key)
      combined.push(id)
    }
  }
  return combined
}

export function noteRepoAwaitingActivityAnswer(repoId: string): void {
  reposAwaitingAnswer.add(repoId)
}

export function noteMissingFolderWorkspace(worktreeId: string): void {
  missingFolderByKey.set(worktreeIdentityKey(worktreeId), worktreeId)
}

export function forgetMissingFolderWorkspace(worktreeId: string): void {
  if (missingFolderByKey.size === 0) {
    return
  }
  missingFolderByKey.delete(worktreeIdentityKey(worktreeId))
}

export function hasMissingFolderWorkspaces(): boolean {
  return missingFolderByKey.size > 0
}

export function isMissingFolderWorkspace(worktreeId: string): boolean {
  return missingFolderByKey.size > 0 && missingFolderByKey.has(worktreeIdentityKey(worktreeId))
}

/** Relist only projects that previously had a workspace waiting for terminal or chat readiness. */
export function notifyWorkspaceActivityAnswered(): void {
  if (reposAwaitingAnswer.size === 0 || !relistRepo) {
    return
  }
  const repos = [...reposAwaitingAnswer]
  reposAwaitingAnswer.clear()
  for (const repoId of repos) {
    relistRepo(repoId)
  }
}

/** Re-evaluate all tracked missing-folder workspaces (e.g. after a terminal disconnect, kept-relay drop, or chat store commit). */
export function recheckMissingFolderWorkspaces(): void {
  if (missingFolderByKey.size === 0 || !relistRepo) {
    return
  }
  const reposToRelist = new Set<string>()
  for (const [key, tracked] of missingFolderByKey) {
    if (workspaceActivityVerdict(tracked) === 'no') {
      missingFolderByKey.delete(key)
      reposToRelist.add(getRepoIdFromWorktreeId(tracked))
    }
  }
  for (const repoId of reposToRelist) {
    relistRepo(repoId)
  }
}

export function resetActiveWorkspaceLivenessForTests(): void {
  terminalSource = null
  chatSource = null
  relistRepo = null
  reposAwaitingAnswer.clear()
  missingFolderByKey.clear()
}
