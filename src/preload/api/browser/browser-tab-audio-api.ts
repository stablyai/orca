/** The tab and workspace let main keep the tab's mute while its pages are freed. */
export type BrowserPageAudioMuteArgs = {
  browserPageId: string
  muted: boolean
  browserTabId?: string
  worktreeId?: string
}

/** window.api.browser members for a tab's sound: the speaker icon and Mute Tab. */
export type BrowserTabAudioApi = {
  setPageAudioMuted: (args: BrowserPageAudioMuteArgs) => Promise<boolean>
  onAudioStateChanged: (
    callback: (event: { browserPageId: string; audible: boolean }) => void
  ) => () => void
  /** A paired viewer muted or unmuted one of this window's pages. */
  onAudioMutedChanged: (
    callback: (event: { browserPageId: string; muted: boolean }) => void
  ) => () => void
}
