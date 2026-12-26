/** Which of main's drop episodes this pane heard of and disclosed; main re-marks an unserved gap on every reveal. */
export class HiddenDropEpisodes {
  private latestEpisode: number | null = null
  private disclosed: { ptyId: string; episode: number } | null = null

  get latest(): number | null {
    return this.latestEpisode
  }

  note(episode: number): void {
    this.latestEpisode = episode
  }

  /** The loss banner was shown, so repeat markers for the latest episode are ignored. */
  discloseLatest(ptyId: string): void {
    if (this.latestEpisode !== null) {
      this.disclosed = { ptyId, episode: this.latestEpisode }
    }
  }

  isDisclosed(ptyId: string, episode: number): boolean {
    return this.disclosed?.ptyId === ptyId && this.disclosed.episode === episode
  }

  reset(): void {
    this.latestEpisode = null
    this.disclosed = null
  }
}
