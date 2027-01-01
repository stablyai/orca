import { useAppStore } from '@/store'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import {
  getRepoExecutionHostId,
  isRemoteExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  extractConversationIdentifiers,
  isSensitiveOrExcludedPath
} from '#shared/speech/dictation/dictation-symbol-extractor'
import type { DictationContext } from '#shared/speech/speech-types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId, splitWorktreeIdForFilesystem } from '#shared/worktree/id'

const MAX_CONTEXT_OPEN_FILES = 20
const MAX_CONTEXT_CONVERSATION_TERMS = 40

function normalizeRemoteRelativePath(raw: string | undefined): string | null {
  if (!raw) {
    return null
  }
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+/, '').trim()
  if (!normalized || normalized.includes('\0') || normalized.startsWith('..')) {
    return null
  }
  const parts = normalized.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    return null
  }
  return isSensitiveOrExcludedPath(normalized) ? null : normalized
}

type ContextOpenFile = ReturnType<typeof useAppStore.getState>['openFiles'][number]

function collectLocalContextOpenFiles(
  openFiles: readonly ContextOpenFile[],
  worktreeId: string,
  activeFileId: string | null
): string[] {
  const worktreeFiles = openFiles.filter(
    (file) =>
      file.worktreeId === worktreeId && !file.externalSshTargetId && !file.runtimeEnvironmentId
  )
  const paths: string[] = []
  const activeFile = activeFileId
    ? worktreeFiles.find((file) => file.id === activeFileId)
    : undefined
  if (activeFile?.filePath) {
    paths.push(activeFile.filePath)
  }
  for (const file of worktreeFiles) {
    if (paths.length >= MAX_CONTEXT_OPEN_FILES) {
      break
    }
    if (file.filePath && !paths.includes(file.filePath)) {
      paths.push(file.filePath)
    }
  }
  return paths
}

function collectRemoteContextOpenFiles(
  openFiles: readonly ContextOpenFile[],
  worktreeId: string,
  activeFileId: string | null,
  parsedHost: ReturnType<typeof parseExecutionHostId>
): string[] {
  if (parsedHost?.kind !== 'runtime' && parsedHost?.kind !== 'ssh') {
    return []
  }
  const worktreeFiles = openFiles.filter((file) => {
    if (file.worktreeId !== worktreeId) {
      return false
    }
    return parsedHost.kind === 'runtime'
      ? !file.externalSshTargetId &&
          (!file.runtimeEnvironmentId || file.runtimeEnvironmentId === parsedHost.environmentId)
      : !file.runtimeEnvironmentId &&
          (!file.externalSshTargetId || file.externalSshTargetId === parsedHost.targetId)
  })
  const relativePaths: string[] = []
  const activeFile = activeFileId
    ? worktreeFiles.find((file) => file.id === activeFileId)
    : undefined
  const activeRelative = normalizeRemoteRelativePath(activeFile?.relativePath)
  if (activeRelative) {
    relativePaths.push(activeRelative)
  }
  for (const file of worktreeFiles) {
    if (relativePaths.length >= MAX_CONTEXT_OPEN_FILES) {
      break
    }
    const rel = normalizeRemoteRelativePath(file.relativePath)
    if (rel && !relativePaths.includes(rel)) {
      relativePaths.push(rel)
    }
  }
  return relativePaths
}

/** The worktree a dictation starts in, scoped to its execution host so remote paths are never read locally. */
export function captureDictationContext(): DictationContext {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  if (!worktreeId) {
    return {}
  }
  const scope = parseWorkspaceKey(worktreeId)
  const folderWorkspace =
    scope?.type === 'folder'
      ? state.folderWorkspaces.find((workspace) => workspace.id === scope.folderWorkspaceId)
      : undefined
  const repo =
    scope?.type === 'folder'
      ? undefined
      : selectRepoByIdForActiveWorkspace(state, getRepoIdFromWorktreeId(worktreeId))
  const executionHostId: ExecutionHostId =
    state.activeWorkspaceExecutionHostId ??
    (folderWorkspace
      ? getRepoExecutionHostId(folderWorkspace)
      : repo
        ? getRepoExecutionHostId(repo)
        : LOCAL_EXECUTION_HOST_ID)
  const isLocalWorkspace = !isRemoteExecutionHostId(executionHostId)

  const worktreePath = isLocalWorkspace
    ? (folderWorkspace?.folderPath ?? splitWorktreeIdForFilesystem(worktreeId)?.worktreePath)
    : undefined
  const openFilePaths = isLocalWorkspace
    ? collectLocalContextOpenFiles(state.openFiles, worktreeId, state.activeFileId)
    : []
  const openFileRelativePaths = isLocalWorkspace
    ? []
    : collectRemoteContextOpenFiles(
        state.openFiles,
        worktreeId,
        state.activeFileId,
        parseExecutionHostId(executionHostId)
      )

  const activeTabs = state.tabsByWorktree[worktreeId] ?? []
  const activeTab = state.activeTabId
    ? activeTabs.find((tab) => tab.id === state.activeTabId)
    : undefined
  const titleSnippets = [activeTab?.customTitle, activeTab?.title].filter(
    (value): value is string => typeof value === 'string' && value.trim().length > 0
  )
  const conversationTerms = [...extractConversationIdentifiers(titleSnippets).keys()].slice(
    0,
    MAX_CONTEXT_CONVERSATION_TERMS
  )

  return {
    worktreeId,
    executionHostId,
    ...(worktreePath ? { worktreePath } : {}),
    ...(openFilePaths.length > 0 ? { openFilePaths } : {}),
    ...(openFileRelativePaths.length > 0 ? { openFileRelativePaths } : {}),
    ...(conversationTerms.length > 0 ? { conversationTerms } : {}),
    ...(repo?.dictationTerms ? { repoTerms: repo.dictationTerms } : {}),
    ...(repo ? { repoName: repo.displayName } : {})
  }
}
