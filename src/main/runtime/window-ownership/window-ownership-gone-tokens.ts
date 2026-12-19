import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'

export type WorkspaceGoneToken = {
  cancelled: boolean
}

/** Tokens for queued and in-flight workspace-gone events, so a newer recreation cancels older work. */
export class WorkspaceGoneTokens {
  private readonly pendingByIdentity = new Map<WorkspaceIdentity, WorkspaceGoneToken>()
  private readonly activeByIdentity = new Map<WorkspaceIdentity, Set<WorkspaceGoneToken>>()

  begin(identity: WorkspaceIdentity): WorkspaceGoneToken {
    const token: WorkspaceGoneToken = { cancelled: false }
    this.pendingByIdentity.set(identity, token)
    return token
  }

  consume(identity: WorkspaceIdentity, token: WorkspaceGoneToken): boolean {
    if (this.pendingByIdentity.get(identity) !== token) {
      return false
    }
    this.pendingByIdentity.delete(identity)
    let active = this.activeByIdentity.get(identity)
    if (!active) {
      active = new Set()
      this.activeByIdentity.set(identity, active)
    }
    active.add(token)
    return true
  }

  finish(identity: WorkspaceIdentity, token: WorkspaceGoneToken): void {
    const active = this.activeByIdentity.get(identity)
    if (!active) {
      return
    }
    active.delete(token)
    if (active.size === 0) {
      this.activeByIdentity.delete(identity)
    }
  }

  noteRecreated(identity: WorkspaceIdentity): void {
    this.pendingByIdentity.delete(identity)
    const active = this.activeByIdentity.get(identity)
    if (!active) {
      return
    }
    for (const token of active) {
      token.cancelled = true
    }
    this.activeByIdentity.delete(identity)
  }
}
