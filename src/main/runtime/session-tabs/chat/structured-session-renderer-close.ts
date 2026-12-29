import { SESSION_TAB_NOT_FOUND_ERROR } from '#shared/workspace-layout/client-views/session-tab-close'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'

/** Reports whether a window accepted the close. */
export async function closeRenderedStructuredSessionTab(
  notifier: Pick<RuntimeNotifier, 'closeSessionTab'> | null | undefined,
  tabId: string,
  worktreeId: string,
  pinConfirmed?: boolean
): Promise<boolean> {
  if (notifier?.closeSessionTab) {
    try {
      await notifier.closeSessionTab(tabId, worktreeId, { pinConfirmed })
      return true
    } catch (error) {
      if (!(error instanceof Error && error.message === SESSION_TAB_NOT_FOUND_ERROR)) {
        throw error
      }
    }
  }
  return false
}
