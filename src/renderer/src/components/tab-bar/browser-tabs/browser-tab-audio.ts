import type { AppState } from '@/store/types'

export const BROWSER_TAB_AUDIO_FIELDS = [
  'browserPagesByWorkspace',
  'browserAudiblePageIds',
  'browserAudioMutedTabIds'
] as const

/** A muted tab keeps its speaker after sound stops, so it can be unmuted from the strip. */
export function browserTabShowsAudio(
  state: Pick<AppState, (typeof BROWSER_TAB_AUDIO_FIELDS)[number]>,
  tabId: string
): boolean {
  return (
    Boolean(state.browserAudioMutedTabIds[tabId]) ||
    (state.browserPagesByWorkspace[tabId] ?? []).some(
      (page) => state.browserAudiblePageIds[page.id]
    )
  )
}
