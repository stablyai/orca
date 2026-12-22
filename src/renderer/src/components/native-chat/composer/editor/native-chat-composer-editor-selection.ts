export class EditorSelection {
  private userOwned = false
  private placedByUser = false
  private appliedPosition: unknown
  claim(): void {
    this.userOwned = true
  }
  isUserOwned(): boolean {
    return this.userOwned
  }
  // Only a click or a key in the editor; programmatic selection writes (dictation, restores) claim without placing.
  markPlacedByUser(): void {
    this.placedByUser = true
  }
  isPlacedByUser(): boolean {
    return this.placedByUser
  }
  hasApplied(position: unknown): boolean {
    return this.appliedPosition === position
  }
  markApplied(position: unknown): void {
    this.appliedPosition = position
  }
}
