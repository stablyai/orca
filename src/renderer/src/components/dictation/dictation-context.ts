import { useAppStore } from '@/store'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import { extractConversationIdentifiers } from '#shared/speech/dictation/dictation-symbol-extractor'
import type { DictationContext } from '#shared/speech/speech-types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId, splitWorktreeIdForFilesystem } from '#shared/worktree/id'

const MAX_CONTEXT_OPEN_FILES = 20
const MAX_CONTEXT_CONVERSATION_TERMS = 40

/** The worktree a dictation starts in, with its repo's terms and active open-file/conversation hints. */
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
  const worktreePath =
    folderWorkspace?.folderPath ?? splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  const repo =
    scope?.type === 'folder'
      ? undefined
      : selectRepoByIdForActiveWorkspace(state, getRepoIdFromWorktreeId(worktreeId))

  const openFilePaths: string[] = []
  const worktreeFiles = state.openFiles.filter((file) => file.worktreeId === worktreeId)
  const activeFile = state.activeFileId
    ? worktreeFiles.find((file) => file.id === state.activeFileId)
    : undefined
  if (activeFile?.filePath) {
    openFilePaths.push(activeFile.filePath)
  }
  for (const file of worktreeFiles) {
    if (openFilePaths.length >= MAX_CONTEXT_OPEN_FILES) {
      break
    }
    if (file.filePath && !openFilePaths.includes(file.filePath)) {
      openFilePaths.push(file.filePath)
    }
  }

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
    ...(worktreePath ? { worktreePath } : {}),
    ...(openFilePaths.length > 0 ? { openFilePaths } : {}),
    ...(conversationTerms.length > 0 ? { conversationTerms } : {}),
    ...(repo?.dictationTerms ? { repoTerms: repo.dictationTerms } : {}),
    ...(repo ? { repoName: repo.displayName } : {})
  }
}
