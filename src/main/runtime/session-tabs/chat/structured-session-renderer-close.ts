import {
  SESSION_TAB_NOT_FOUND_ERROR,
  type SessionTabCloseConsent
} from '#shared/workspace-layout/client-views/session-tab-close'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'

/** A renderer that already removed the captured tab has acknowledged the close. */
export async function closeRenderedStructuredSessionTab(
  notifier: Pick<RuntimeNotifier, 'closeSessionTab'> | null | undefined,
  tabId: string,
  worktreeId: string,
  consent?: SessionTabCloseConsent
): Promise<void> {
  if (notifier?.closeSessionTab) {
    try {
      await notifier.closeSessionTab(tabId, worktreeId, consent)
    } catch (error) {
      if (!(error instanceof Error && error.message === SESSION_TAB_NOT_FOUND_ERROR)) {
        throw error
      }
    }
  }
}
