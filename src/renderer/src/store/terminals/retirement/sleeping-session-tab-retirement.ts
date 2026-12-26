import type { AppState } from '../../types'
import { recordDraft } from '../../record-transitions/keyed-record-transitions'

/** The saved agent sessions less those of a tab that is gone for good; the same record when it held none. */
export function withoutSleepingSessionsOfTab(
  sessions: AppState['sleepingAgentSessionsByPaneKey'],
  tabId: string
): AppState['sleepingAgentSessionsByPaneKey'] {
  const draft = recordDraft(sessions)
  for (const [paneKey, record] of Object.entries(sessions)) {
    if (paneKey.startsWith(`${tabId}:`) || record.tabId === tabId) {
      draft.delete(paneKey)
    }
  }
  return draft.finish()
}
