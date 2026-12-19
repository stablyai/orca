import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'

/** Tokens for queued workspace-gone events, so a newer recreation cancels older queued tasks. */
export class WorkspaceGoneTokens {
  private readonly pendingByIdentity = new Map<WorkspaceIdentity, symbol>()

  begin(identity: WorkspaceIdentity): symbol {
    const token = Symbol(identity)
    this.pendingByIdentity.set(identity, token)
    return token
  }

  consume(identity: WorkspaceIdentity, token: symbol): boolean {
    if (this.pendingByIdentity.get(identity) !== token) {
      return false
    }
    this.pendingByIdentity.delete(identity)
    return true
  }

  noteRecreated(identity: WorkspaceIdentity): void {
    this.pendingByIdentity.delete(identity)
  }
}
