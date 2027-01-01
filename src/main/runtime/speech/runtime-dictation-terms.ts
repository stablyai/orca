import {
  dictationTermsFor,
  type DictationTerm
} from '#shared/speech/dictation/dictation-dictionary'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { collectAgentConversationTexts } from '../../speech/dictation-conversation-context'
import { resolveBuiltInDictationTerms } from '../../speech/workspace-dictation-vocabulary-service'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { RUNTIME_REMOTE_WORKSPACE_VOCABULARY_DEPS } from './runtime-remote-vocabulary-deps'

/** This host's dictionary for a worktree; a folder workspace has no repo row, so it gets the personal terms. */
function hostDictationTerms(store: RuntimeStore, worktreeId: string | undefined): DictationTerm[] {
  const repo = worktreeId ? store.getRepo(getRepoIdFromWorktreeId(worktreeId)) : undefined
  return dictationTermsFor(store.getSettings().voice, repo)
}

/** Manual terms merged with bounded dynamic workspace symbols (manual spellings strictly override). */
export function hostDictationTermsWithWorkspace(
  store: RuntimeStore,
  worktreeId: string | undefined
): Promise<DictationTerm[]> {
  if (!worktreeId) {
    return Promise.resolve(hostDictationTerms(store, undefined))
  }
  return resolveBuiltInDictationTerms(
    store,
    { worktreeId },
    {
      timeoutMs: 250,
      readConversationTexts: collectAgentConversationTexts,
      remoteDeps: RUNTIME_REMOTE_WORKSPACE_VOCABULARY_DEPS
    }
  )
}
