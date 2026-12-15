import type { RemoteBrowserPageSession } from './remote-browser-page-session'
import type {
  RemoteBrowserOperationToken,
  RemoteBrowserOperationTokens
} from './remote-browser-stream-tokens'

// The same operation can fail before a viewer has claimed a stream token.
function createRemoteBrowserStreamRestartAttempt(
  tokens: RemoteBrowserOperationTokens,
  token: RemoteBrowserOperationToken,
  run: () => Promise<void>,
  onFailure: (error: unknown) => void
): () => Promise<void> {
  return async () => {
    if (!tokens.isCurrent(token)) {
      return
    }
    try {
      await run()
    } catch (error) {
      if (tokens.isCurrent(token)) {
        onFailure(error)
      }
    }
  }
}

export function openRemoteBrowserPage(
  token: RemoteBrowserOperationToken,
  deps: {
    session: RemoteBrowserPageSession
    tokens: RemoteBrowserOperationTokens
    closeMissingRemotePage: (id: string) => void
    attach: (page: RemoteBrowserOperationToken, refresh: boolean, passive: boolean) => Promise<void>
    reportStreamFailure: (error: unknown, retry: (() => Promise<void>) | null) => void
  }
): void {
  const { session, tokens, closeMissingRemotePage, attach, reportStreamFailure } = deps
  const existing = session.existingPage(token)
  const openPage = async (passive: boolean): Promise<void> => {
    const ensured = existing ? await session.readExistingPage(token, existing, passive) : undefined
    if (ensured === null || !tokens.isCurrent(token)) {
      return
    }
    if (ensured === undefined) {
      if (passive) {
        closeMissingRemotePage(token.tabId)
        return
      }
      // A lost create reply leaves the outcome unknown. Never enqueue the create.
      try {
        const pageId = await session.createRemotePage(token)
        if (pageId) {
          await attach({ ...token, remotePageId: pageId }, true, false)
        }
      } catch (error) {
        if (tokens.isCurrent(token)) {
          reportStreamFailure(error, null)
        }
      }
      return
    }
    const page = { ...token, remotePageId: ensured.pageId }
    if (tokens.isCurrent(page)) {
      ensured.tabAdmission.apply(ensured.tab)
      await attach(page, false, passive)
    }
  }
  const failed = (error: unknown): void => reportStreamFailure(error, retry)
  const retry = createRemoteBrowserStreamRestartAttempt(tokens, token, () => openPage(true), failed)
  void createRemoteBrowserStreamRestartAttempt(tokens, token, () => openPage(false), failed)()
}
