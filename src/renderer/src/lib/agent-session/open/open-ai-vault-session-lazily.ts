import { isLazyChunkLoadError, loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { activateAiVaultStructuredSession } from './activate-ai-vault-structured-session'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { showChatOpenUnavailable } from './chat-open-failure-toast'
import { watchChatOpenIntent } from './chat-open-intent'

type OpenArgs = Parameters<typeof activateAiVaultStructuredSession>

// Not memoized: a rejected import must never be replayed to the next click.
const loadOpener = () => import('./activate-ai-vault-structured-session')

/** `activateAiVaultStructuredSession` for callers that keep its chunk out of startup. The intent is
 *  taken before the chunk loads, so a later click or navigation always beats a cold first open.
 *  Like the opener's own failures, a chunk that cannot load is shown here, never thrown. */
export async function openAiVaultSessionLazily(...args: OpenArgs): Promise<boolean> {
  const [session, options] = args
  const intent = watchChatOpenIntent()
  const current = () => !intent.moved() && options?.current?.() !== false
  try {
    options?.onIntent?.(current)
    const opener = await loadChunkWithRetry(loadOpener, {
      reloadKey: 'ai-vault-session-open',
      canRecover: () => false
    }).catch((error: unknown) => ({ error }))
    if (!current()) {
      options?.onSuperseded?.()
      return false
    }
    if ('error' in opener) {
      console.error('[chat-open] opener chunk failed to load', opener.error)
      const retry = options?.retry ?? (() => openAiVaultSessionLazily(...args))
      showChatOpenUnavailable(
        { detail: chunkFailureDetail(opener.error), retry: () => void retry().catch(() => {}) },
        session.agent
      )
      return false
    }
    return await opener.activateAiVaultStructuredSession(...args)
  } finally {
    intent.stop()
  }
}

/** The browser's reason; the contained error's own message only says that recovery was skipped. */
function chunkFailureDetail(error: unknown): string {
  return errorMessage(isLazyChunkLoadError(error) ? error.cause : error)
}
