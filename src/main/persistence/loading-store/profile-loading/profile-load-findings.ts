/** What loading the profile learned that its first save and later layout checks still need. */
export class ProfileLoadFindings {
  private changedOnLoad = false
  private reposUnmoved = false
  private savedChatUiSwitch: { readonly experimentalNativeChat: unknown } | undefined

  /** The load rewrote saved data, so the whole profile must be saved again. */
  get needsSave(): boolean {
    return this.changedOnLoad
  }

  /** As of the load's sweeps: a later failed record read must not reopen what they purged. */
  get provedReposUnmoved(): boolean {
    return this.reposUnmoved
  }

  /** The retired Chat UI switch as it was saved, which every save writes back; undefined when absent. */
  get originalExperimentalNativeChat(): { readonly experimentalNativeChat: unknown } | undefined {
    return this.savedChatUiSwitch
  }

  requestSave(): void {
    this.changedOnLoad = true
  }

  recordReposUnmoved(proved: boolean): void {
    this.reposUnmoved = proved
  }

  keepExperimentalNativeChat(
    saved: { readonly experimentalNativeChat: unknown } | undefined
  ): void {
    this.savedChatUiSwitch = saved
  }
}
