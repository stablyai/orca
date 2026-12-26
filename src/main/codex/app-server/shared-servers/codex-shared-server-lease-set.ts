/** A server's leases, indexed by chat so a joining chat's check doesn't walk every other chat's. */
export class CodexSharedServerLeaseSet<
  Lease extends { readonly sessionId: string | null }
> extends Set<Lease> {
  private readonly bySession = new Map<string, Set<Lease>>()

  /** Whether the chat has a lease here, other than `except`. */
  hasSession(sessionId: string, except?: Lease): boolean {
    const held = this.bySession.get(sessionId)
    return !!held && held.size > (except && held.has(except) ? 1 : 0)
  }

  override add(lease: Lease): this {
    if (lease.sessionId !== null) {
      const held = this.bySession.get(lease.sessionId)
      if (held) {
        held.add(lease)
      } else {
        this.bySession.set(lease.sessionId, new Set([lease]))
      }
    }
    return super.add(lease)
  }

  override delete(lease: Lease): boolean {
    if (lease.sessionId !== null) {
      const held = this.bySession.get(lease.sessionId)
      if (held?.delete(lease) && held.size === 0) {
        this.bySession.delete(lease.sessionId)
      }
    }
    return super.delete(lease)
  }

  override clear(): void {
    this.bySession.clear()
    super.clear()
  }
}
