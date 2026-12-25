/** What this adapter may no longer do with its daemon. */
export class DaemonPtyClosure {
  /** No respawn and no new session; an idle retirement the daemon refused opens it again. */
  adoptionClosed = false
  permanentlyClosed = false
  clientDisconnected = false

  closeForGood(): void {
    this.permanentlyClosed = this.adoptionClosed = true
  }
}
