import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { activateAiVaultStructuredSession } from './activate-ai-vault-structured-session'
import { watchChatOpenIntent } from './chat-open-intent'

type OpenArgs = Parameters<typeof activateAiVaultStructuredSession>

// Not memoized: a rejected import must never be replayed to the next click.
const loadOpener = () => import('./activate-ai-vault-structured-session')

/** `activateAiVaultStructuredSession` for callers that keep its chunk out of startup. The intent is
 *  taken before the chunk loads, so a later click or navigation always beats a cold first open. */
export async function openAiVaultSessionLazily(...args: OpenArgs): Promise<boolean> {
  const intent = watchChatOpenIntent()
  try {
    const { activateAiVaultStructuredSession } = await loadChunkWithRetry(loadOpener, {
      reloadKey: 'ai-vault-session-open',
      canRecover: () => false
    })
    if (intent.moved() || args[1]?.current?.() === false) {
      args[1]?.onSuperseded?.()
      return false
    }
    return await activateAiVaultStructuredSession(...args)
  } finally {
    intent.stop()
  }
}
