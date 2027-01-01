import type { DictationVocabularySnapshot } from '#shared/speech/dictation/dictation-vocabulary-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { collectAgentConversationTexts } from '../../speech/dictation-conversation-context'
import { resolveExternalDictationVocabulary } from '../../speech/workspace-dictation-vocabulary-service'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import { RUNTIME_REMOTE_WORKSPACE_VOCABULARY_DEPS } from './runtime-remote-vocabulary-deps'

type DictationVocabularyControllerDeps = {
  getStore: () => RuntimeStore | null
  resolveWorkspaceSelector: (
    selector: string,
    options?: { matchFolders?: boolean }
  ) => Promise<ResolvedWorktree>
  resolveWorkspacePath: (worktreeId: string) => Promise<string | null>
  getWorkspaceSessionForWorktree: (worktreeId: string) => WorkspaceSessionState | null
  readConversationTexts?: (worktreeId: string) => readonly string[]
}

/**
 * Serves read-only dictation vocabulary snapshots over local RPC/CLI, even when Orca's built-in
 * speech engine is disabled. Strictly fail-closed unless the owning repository opts in.
 */
export class RuntimeDictationVocabularyController {
  constructor(private readonly deps: DictationVocabularyControllerDeps) {}

  async getVocabulary(
    params: { worktree?: string; limit?: number } = {}
  ): Promise<DictationVocabularySnapshot> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const readConversationTexts = this.deps.readConversationTexts ?? collectAgentConversationTexts
    if (params.worktree) {
      const resolved = await this.deps.resolveWorkspaceSelector(params.worktree, {
        matchFolders: true
      })
      return resolveExternalDictationVocabulary({
        store,
        worktreeId: resolved.id,
        worktreePath: resolved.path,
        session: this.deps.getWorkspaceSessionForWorktree(resolved.id),
        limit: params.limit,
        readConversationTexts,
        remoteDeps: RUNTIME_REMOTE_WORKSPACE_VOCABULARY_DEPS
      })
    }

    const activeSession = store.getWorkspaceSession()
    const activeWorktreeId =
      activeSession.activeWorktreeId ??
      activeSession.activeWorkspaceKey ??
      store.getUI?.()?.lastActiveWorktreeId ??
      null
    if (!activeWorktreeId) {
      return resolveExternalDictationVocabulary({
        store,
        worktreeId: null,
        limit: params.limit,
        readConversationTexts
      })
    }
    const worktreePath = await this.deps.resolveWorkspacePath(activeWorktreeId).catch(() => null)
    return resolveExternalDictationVocabulary({
      store,
      worktreeId: activeWorktreeId,
      worktreePath,
      session: this.deps.getWorkspaceSessionForWorktree(activeWorktreeId) ?? activeSession,
      limit: params.limit,
      readConversationTexts,
      remoteDeps: RUNTIME_REMOTE_WORKSPACE_VOCABULARY_DEPS
    })
  }
}
